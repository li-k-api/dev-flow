import {
  copyLineDown,
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
} from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  findNext,
  findPrevious,
  highlightSelectionMatches,
  replaceAll,
  replaceNext,
  SearchQuery,
  search,
  searchKeymap,
  selectNextOccurrence,
  setSearchQuery,
} from '@codemirror/search';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Braces,
  Check,
  CircleDot,
  Copy,
  FileCode2,
  Keyboard,
  Link2,
  List,
  Minimize2,
  Pencil,
  Pin,
  Plus,
  Replace,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MEMO_THEME } from '@/lib/codemirror-theme';
import { copyAndNotify } from '@/lib/notify';
import { apiFetch } from '@/lib/sidecar';
import { useDismiss } from '@/lib/use-dismiss';
import type {
  FileSearchResponse,
  FileSearchResult,
  GitHubIssue,
  MemoFileLink,
  MemoIssueLink,
  MemoNote,
} from '@/types';
import { sortMemosPinnedFirst } from '../../../../../src/memo-links.mjs';
import { parseJsonc } from '../../../../../src/preview-parsers.mjs';

interface MemoTabProps {
  notes: MemoNote[];
  activeId: string;
  loading: boolean;
  saveStatus: 'saved' | 'saving' | 'error';
  onSelectNote: (id: string) => void;
  onUpdateContent: (id: string, content: string) => void;
  onAddNote: () => MemoNote;
  onRenameNote: (id: string, title: string) => void;
  onDeleteNote: (id: string) => void;
  onTogglePin: (id: string) => void;
  onLinkFile: (id: string, link: MemoFileLink) => void;
  onUnlinkFile: (id: string, link: MemoFileLink) => void;
  onLinkIssue: (id: string, link: MemoIssueLink) => void;
  onUnlinkIssue: (
    id: string,
    link: Pick<MemoIssueLink, 'number' | 'repoPath' | 'remoteSlug'>,
  ) => void;
  repoPath: string | null;
  activeFilePath?: string | null;
  remoteSlug?: string | null;
  canJumpToIssue: boolean;
  branchIssueNumber: number | null;
  issues: GitHubIssue[];
  issuesLoaded: boolean;
  onEnsureIssuesLoaded: () => void;
  onPromoteToIssue: (note: MemoNote) => void;
  onJumpToFile: (link: MemoFileLink, exists: boolean) => void;
  onJumpToIssue: (link: MemoIssueLink) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  requestedMemoId?: { id: string; seq: number } | null;
}

function getBaseName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function getFolderName(repoPath: string): string {
  const parts = repoPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || repoPath;
}

function normalizeRepoPath(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function countNoteLinks(note: MemoNote): number {
  return (note.links?.files?.length ?? 0) + (note.links?.issues?.length ?? 0);
}

function makeSnippet(content: string): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (!clean) return '빈 메모';
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean;
}

function addCursorVertical(view: EditorView, direction: -1 | 1): boolean {
  const { state } = view;
  const newRanges = [...state.selection.ranges];
  let changed = false;

  for (const range of state.selection.ranges) {
    const curLine = state.doc.lineAt(range.head);
    const targetLineNum = curLine.number + direction;
    if (targetLineNum < 1 || targetLineNum > state.doc.lines) continue;
    const col = range.head - curLine.from;
    const targetLine = state.doc.line(targetLineNum);
    const nextPos = Math.min(targetLine.from + col, targetLine.to);
    newRanges.push(EditorSelection.cursor(nextPos));
    changed = true;
  }

  if (!changed) return false;
  view.dispatch({
    selection: EditorSelection.create(newRanges, newRanges.length - 1),
    scrollIntoView: true,
  });
  return true;
}

function addCursorsToLineEnds(view: EditorView): boolean {
  const { state } = view;
  const cursors = [];
  for (const range of state.selection.ranges) {
    const fromLine = state.doc.lineAt(range.from).number;
    let toLine = state.doc.lineAt(range.to).number;
    if (range.to > range.from && range.to === state.doc.line(toLine).from) {
      toLine -= 1;
    }
    for (let ln = fromLine; ln <= Math.max(fromLine, toLine); ln += 1) {
      cursors.push(EditorSelection.cursor(state.doc.line(ln).to));
    }
  }
  if (cursors.length === 0) return false;
  view.dispatch({
    selection: EditorSelection.create(cursors, cursors.length - 1),
    scrollIntoView: true,
  });
  return true;
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function MemoTab({
  notes,
  activeId,
  loading,
  saveStatus,
  onSelectNote,
  onUpdateContent,
  onAddNote,
  onRenameNote,
  onDeleteNote,
  onTogglePin,
  onLinkFile,
  onUnlinkFile,
  onLinkIssue,
  onUnlinkIssue,
  repoPath,
  activeFilePath = null,
  remoteSlug = null,
  canJumpToIssue,
  branchIssueNumber,
  issues,
  issuesLoaded,
  onEnsureIssuesLoaded,
  onPromoteToIssue,
  onJumpToFile,
  onJumpToIssue,
  onNotify,
  requestedMemoId = null,
}: MemoTabProps) {
  // Rename state
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  // List & link panels
  const [listOpen, setListOpen] = useState(false);
  const [linkMenuOpen, setLinkMenuOpen] = useState(false);
  const [linkTab, setLinkTab] = useState<'file' | 'issue'>('file');
  const [linkSearch, setLinkSearch] = useState('');
  const [fileSearchResults, setFileSearchResults] = useState<FileSearchResult[]>([]);
  const [fileSearchLoading, setFileSearchLoading] = useState(false);
  const [fileExistsMap, setFileExistsMap] = useState<Record<string, boolean>>({});
  const linkMenuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(linkMenuOpen, linkMenuRef, () => setLinkMenuOpen(false));

  // Search & Replace panel state
  const [searchOpen, setSearchOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegexp, setUseRegexp] = useState(false);
  const [matchStats, setMatchStats] = useState<{
    total: number;
    current: number;
    regexError: boolean;
  }>({ total: 0, current: 0, regexError: false });

  // Editor info & helpers
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [cursorInfo, setCursorInfo] = useState({
    line: 1,
    col: 1,
    cursors: 1,
    lines: 1,
    chars: 0,
  });

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const syncingDocRef = useRef(false);
  const syncedNoteIdRef = useRef<string | null>(null);
  const syncedLoadedRef = useRef(false);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const onUpdateContentRef = useRef(onUpdateContent);
  onUpdateContentRef.current = onUpdateContent;
  const lastRequestedMemoSeqRef = useRef<number>(-1);
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const searchTextRef = useRef(searchText);
  searchTextRef.current = searchText;
  const isJsonLangRef = useRef(false);
  const fileSearchSeqRef = useRef(0);

  const sortedNotes = useMemo(() => sortMemosPinnedFirst(notes), [notes]);
  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeId) || notes[0] || null,
    [notes, activeId],
  );
  const normCurrentRepo = normalizeRepoPath(repoPath);

  const updateCursorStats = useCallback((view: EditorView) => {
    const { state } = view;
    const main = state.selection.main;
    const lineObj = state.doc.lineAt(main.head);
    setCursorInfo({
      line: lineObj.number,
      col: main.head - lineObj.from + 1,
      cursors: state.selection.ranges.length,
      lines: state.doc.lines,
      chars: state.doc.length,
    });
  }, []);

  const syncLanguageExtension = useCallback((view: EditorView, text: string) => {
    const trimmed = text.trimStart();
    const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[');
    if (looksJson === isJsonLangRef.current) return;
    isJsonLangRef.current = looksJson;
    queueMicrotask(() => {
      if (viewRef.current !== view) return;
      view.dispatch({
        effects: langCompartmentRef.current.reconfigure(looksJson ? [json()] : []),
      });
    });
  }, []);

  const replaceEditorDoc = useCallback(
    (content: string, { focus = false }: { focus?: boolean } = {}) => {
      const view = viewRef.current;
      if (!view) return;
      if (view.state.doc.toString() !== content) {
        syncingDocRef.current = true;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: content },
          selection: EditorSelection.cursor(0),
        });
        syncingDocRef.current = false;
      }
      syncLanguageExtension(view, content);
      updateCursorStats(view);
      if (focus) view.focus();
    },
    [syncLanguageExtension, updateCursorStats],
  );

  // Mount CodeMirror 6 EditorView once
  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is created once; the callbacks it uses read refs, so they never go stale
  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const customKeymap = keymap.of([
      {
        key: 'Mod-f',
        run: () => {
          setSearchOpen(true);
          requestAnimationFrame(() => searchInputRef.current?.focus());
          return true;
        },
      },
      {
        key: 'Mod-h',
        run: () => {
          setSearchOpen(true);
          setReplaceOpen(true);
          requestAnimationFrame(() => {
            if (searchTextRef.current) replaceInputRef.current?.focus();
            else searchInputRef.current?.focus();
          });
          return true;
        },
      },
      {
        key: 'Mod-d',
        run: selectNextOccurrence,
      },
      {
        key: 'Mod-Alt-ArrowUp',
        run: (view) => addCursorVertical(view, -1),
      },
      {
        key: 'Mod-Alt-ArrowDown',
        run: (view) => addCursorVertical(view, 1),
      },
      {
        key: 'Shift-Alt-i',
        run: addCursorsToLineEnds,
      },
      {
        key: 'Alt-ArrowUp',
        run: moveLineUp,
      },
      {
        key: 'Alt-ArrowDown',
        run: moveLineDown,
      },
      {
        key: 'Shift-Alt-ArrowDown',
        run: copyLineDown,
      },
      {
        key: 'Escape',
        run: (view) => {
          if (view.state.selection.ranges.length > 1) {
            view.dispatch({
              selection: EditorSelection.single(
                view.state.selection.main.anchor,
                view.state.selection.main.head,
              ),
            });
            return true;
          }
          if (searchOpenRef.current) {
            setSearchOpen(false);
            return true;
          }
          return false;
        },
      },
    ]);

    const state = EditorState.create({
      doc: '',
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        rectangularSelection(),
        crosshairCursor(),
        bracketMatching(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        highlightSelectionMatches(),
        search({ top: true }),
        EditorState.allowMultipleSelections.of(true),
        EditorView.clickAddsSelectionRange.of((e) => e.altKey),
        langCompartmentRef.current.of([]),
        MEMO_THEME,
        customKeymap,
        keymap.of([indentWithTab, ...searchKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            updateCursorStats(update.view);
          }
          if (update.docChanged && !syncingDocRef.current) {
            const nextText = update.state.doc.toString();
            syncLanguageExtension(update.view, nextText);
            onUpdateContentRef.current(activeIdRef.current, nextText);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    updateCursorStats(view);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Synchronize CodeMirror doc ONLY on initial hydration or when switching active note ID
  useEffect(() => {
    if (!viewRef.current || !activeNote) return;
    if (!loading && !syncedLoadedRef.current) {
      syncedLoadedRef.current = true;
      syncedNoteIdRef.current = activeNote.id;
      replaceEditorDoc(activeNote.content);
      return;
    }
    if (syncedNoteIdRef.current !== activeNote.id) {
      syncedNoteIdRef.current = activeNote.id;
      replaceEditorDoc(activeNote.content);
    }
  }, [loading, activeNote, replaceEditorDoc]);

  // Verify existence of linked files in the active workspace so deleted files render safely
  const linkedFilePathsKey = useMemo(() => {
    if (!normCurrentRepo) return '';
    const paths = new Set<string>();
    for (const note of notes) {
      for (const f of note.links?.files || []) {
        if (normalizeRepoPath(f.repoPath) === normCurrentRepo && f.path) {
          paths.add(f.path);
        }
      }
    }
    return Array.from(paths).sort().join('\n');
  }, [notes, normCurrentRepo]);

  useEffect(() => {
    if (!repoPath || !linkedFilePathsKey) {
      setFileExistsMap({});
      return;
    }
    let cancelled = false;
    const paths = linkedFilePathsKey.split('\n').filter(Boolean);
    void apiFetch<{ exists: Record<string, boolean> }>('/api/files/check-exists', {
      method: 'POST',
      body: JSON.stringify({ repoPath, paths }),
    })
      .then((res) => {
        if (!cancelled && res?.exists) setFileExistsMap(res.exists);
      })
      .catch(() => {
        // Keep unknown paths as assumed-existing when probe fails transiently.
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, linkedFilePathsKey]);

  // Load issues when opening link popover on the issue tab
  useEffect(() => {
    if (linkMenuOpen && linkTab === 'issue' && canJumpToIssue && !issuesLoaded) {
      onEnsureIssuesLoaded();
    }
  }, [linkMenuOpen, linkTab, canJumpToIssue, issuesLoaded, onEnsureIssuesLoaded]);

  // Debounced file search inside the link popover
  useEffect(() => {
    if (!linkMenuOpen || linkTab !== 'file' || !repoPath) {
      setFileSearchLoading(false);
      return;
    }
    const q = linkSearch.trim();
    if (!q) {
      setFileSearchResults([]);
      setFileSearchLoading(false);
      return;
    }
    const seq = ++fileSearchSeqRef.current;
    setFileSearchLoading(true);
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({ repoPath, q, limit: '15' });
      void apiFetch<FileSearchResponse>(`/api/files/search?${qs.toString()}`)
        .then((res) => {
          if (seq !== fileSearchSeqRef.current) return;
          setFileSearchResults((res.results || []).filter((r) => r.type === 'file'));
        })
        .catch(() => {
          if (seq !== fileSearchSeqRef.current) return;
          setFileSearchResults([]);
        })
        .finally(() => {
          if (seq === fileSearchSeqRef.current) setFileSearchLoading(false);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [linkMenuOpen, linkTab, repoPath, linkSearch]);

  // Sync search query & match counter with CodeMirror
  const recomputeSearch = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!searchOpen || !searchText) {
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) });
      setMatchStats({ total: 0, current: 0, regexError: false });
      return;
    }
    const sq = new SearchQuery({
      search: searchText,
      replace: replaceText,
      caseSensitive,
      regexp: useRegexp,
    });
    if (!sq.valid) {
      setMatchStats({ total: 0, current: 0, regexError: true });
      return;
    }
    view.dispatch({ effects: setSearchQuery.of(sq) });

    let total = 0;
    let current = 0;
    const head = view.state.selection.main.from;
    const cursor = sq.getCursor(view.state.doc);
    let step = cursor.next();
    while (!step.done && total < 5000) {
      total += 1;
      if (current === 0 && step.value.from >= head) {
        current = total;
      }
      step = cursor.next();
    }
    setMatchStats({ total, current: current || (total > 0 ? 1 : 0), regexError: false });
  }, [searchOpen, searchText, replaceText, caseSensitive, useRegexp]);

  useEffect(() => {
    recomputeSearch();
  }, [recomputeSearch, notes, activeId]);

  const switchNote = (nextId: string) => {
    if (nextId === activeIdRef.current) return;
    setRenaming(false);
    onSelectNote(nextId);
    const target = notes.find((n) => n.id === nextId);
    if (target) {
      syncedNoteIdRef.current = target.id;
      replaceEditorDoc(target.content, { focus: true });
    }
  };

  // Switch note when requested externally (e.g. from the command palette, File or Issue tab).
  useEffect(() => {
    if (!requestedMemoId || requestedMemoId.seq === lastRequestedMemoSeqRef.current) return;
    lastRequestedMemoSeqRef.current = requestedMemoId.seq;
    setRenaming(false);
    onSelectNote(requestedMemoId.id);
    const target = notes.find((n) => n.id === requestedMemoId.id);
    if (target) {
      syncedNoteIdRef.current = target.id;
      replaceEditorDoc(target.content, { focus: true });
    }
  }, [requestedMemoId, notes, onSelectNote, replaceEditorDoc]);

  const handleAddNote = () => {
    setRenaming(false);
    const created = onAddNote();
    syncedNoteIdRef.current = created.id;
    replaceEditorDoc('', { focus: true });
  };

  const handleDeleteNote = () => {
    if (notes.length <= 1) return;
    setRenaming(false);
    onDeleteNote(activeId);
  };

  const resolveIssueDisplay = useCallback(
    (link: MemoIssueLink) => {
      const linkSlug = link.remoteSlug?.trim().toLowerCase() || '';
      const curSlug = remoteSlug?.trim().toLowerCase() || '';
      const sameRepo =
        linkSlug && curSlug
          ? linkSlug === curSlug
          : normalizeRepoPath(link.repoPath) === normCurrentRepo;
      const found = sameRepo ? issues.find((i) => i.number === link.number) : undefined;
      return {
        sameRepo,
        found,
        isClosed: found ? String(found.state).toUpperCase() === 'CLOSED' : false,
        title: found?.title || link.titleSnapshot || `이슈 #${link.number}`,
      };
    },
    [issues, remoteSlug, normCurrentRepo],
  );

  const isFileLinkMissing = useCallback(
    (link: MemoFileLink) => {
      const sameRepo = normalizeRepoPath(link.repoPath) === normCurrentRepo;
      if (!sameRepo) return false;
      return fileExistsMap[link.path] === false;
    },
    [normCurrentRepo, fileExistsMap],
  );

  const filteredIssuesForLink = useMemo(() => {
    const q = linkSearch.trim().toLowerCase();
    return issues
      .filter((iss) => {
        if (!q) return true;
        return (
          `#${iss.number}`.includes(q) ||
          String(iss.number).includes(q) ||
          (iss.title || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [issues, linkSearch]);

  const applyTransform = (
    fn: (text: string) => string,
    successMsg: string,
    options?: { isJson?: boolean },
  ) => {
    const view = viewRef.current;
    if (!view) return;
    const { state } = view;
    const main = state.selection.main;
    const useSelection = !main.empty;
    const from = useSelection ? main.from : 0;
    const to = useSelection ? main.to : state.doc.length;
    const targetText = state.doc.sliceString(from, to);
    try {
      const nextText = fn(targetText);
      view.dispatch({
        changes: { from, to, insert: nextText },
        selection: EditorSelection.cursor(from),
      });
      if (options?.isJson) {
        syncLanguageExtension(view, view.state.doc.toString());
      }
      view.focus();
      onNotify(successMsg);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const formatJson = (pretty: boolean) => {
    applyTransform(
      (text) => {
        const res = parseJsonc(text);
        if (!res.ok) {
          throw new Error(`JSON 파싱 오류: ${res.error}`);
        }
        return pretty ? JSON.stringify(res.value, null, 2) : JSON.stringify(res.value);
      },
      pretty ? 'JSON을 정렬(Pretty)했습니다.' : 'JSON을 압축(Minify)했습니다.',
      { isJson: true },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Note Switcher Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <Button
            type="button"
            variant={listOpen ? 'secondary' : 'ghost'}
            size="icon"
            className="h-6 w-6 shrink-0"
            title="메모 목록 및 연결 보기"
            aria-label="메모 목록 보기"
            aria-pressed={listOpen}
            onClick={() => setListOpen((prev) => !prev)}
          >
            <List className="h-3.5 w-3.5" />
          </Button>
          {renaming && activeNote ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const clean = renameDraft.trim() || activeNote.title;
                onRenameNote(activeNote.id, clean);
                setRenaming(false);
              }}
            >
              <Input
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => setRenaming(false)}
                autoFocus
                className="h-6 w-32 text-xs"
              />
            </form>
          ) : (
            sortedNotes.map((note) => {
              const active = note.id === activeId;
              const linkCount = countNoteLinks(note);
              return (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => switchNote(note.id)}
                  onDoubleClick={() => {
                    if (active) {
                      setRenameDraft(note.title);
                      setRenaming(true);
                    }
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border border-[var(--ui-border-strong)] bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  {note.pinned ? (
                    <Pin className="h-2.5 w-2.5 shrink-0 text-[var(--ui-primary)]" />
                  ) : null}
                  <span>{note.title}</span>
                  {linkCount > 0 ? (
                    <span className="font-mono-code tabular text-[10px] text-[var(--ui-muted)]">
                      {linkCount}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0"
            title="새 메모 추가"
            onClick={handleAddNote}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          {activeNote ? (
            <>
              <Button
                type="button"
                variant={activeNote.pinned ? 'secondary' : 'ghost'}
                size="icon"
                className={`h-6 w-6 shrink-0 ${activeNote.pinned ? 'text-[var(--ui-primary)]' : ''}`}
                title={activeNote.pinned ? '고정 해제' : '메모 상단 고정'}
                aria-label={activeNote.pinned ? '메모 고정 해제' : '메모 고정'}
                aria-pressed={Boolean(activeNote.pinned)}
                onClick={() => onTogglePin(activeNote.id)}
              >
                <Pin className="h-3 w-3" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                title="메모 이름 수정"
                onClick={() => {
                  setRenameDraft(activeNote.title);
                  setRenaming(true);
                }}
              >
                <Pencil className="h-3 w-3" />
              </Button>
            </>
          ) : null}
          {notes.length > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 text-[var(--ui-muted)] hover:text-[var(--ui-bad)]"
              title="현재 메모 삭제"
              onClick={handleDeleteNote}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          ) : null}
        </div>

        <span className="shrink-0 text-[11px] text-[var(--ui-muted)]">
          {loading
            ? '불러오는 중…'
            : saveStatus === 'saving'
              ? '저장 중…'
              : saveStatus === 'error'
                ? '저장 실패'
                : '저장됨'}
        </span>
      </div>

      {/* Expandable Memo List with Clickable Link Badges */}
      {listOpen ? (
        <div className="max-h-52 shrink-0 overflow-y-auto border-b border-[var(--ui-border-strong)] bg-[var(--ui-card)] divide-y divide-[var(--ui-border)]">
          {sortedNotes.map((note) => {
            const isActive = note.id === activeId;
            const fileLinks = note.links?.files || [];
            const issueLinks = note.links?.issues || [];
            return (
              <div
                key={note.id}
                className={`px-3 py-2 text-xs transition-colors ${
                  isActive ? 'bg-[var(--ui-accent-soft)]' : 'hover:bg-[var(--ui-hover)]'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onTogglePin(note.id)}
                    title={note.pinned ? '고정 해제' : '고정'}
                    aria-label={`${note.title} ${note.pinned ? '고정 해제' : '고정'}`}
                    className={`rounded p-0.5 cursor-pointer ${
                      note.pinned
                        ? 'text-[var(--ui-primary)]'
                        : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                    }`}
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => switchNote(note.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    <span className="truncate font-medium text-[var(--ui-fg)]">{note.title}</span>
                    <span className="truncate text-[11px] text-[var(--ui-muted)]">
                      {makeSnippet(note.content)}
                    </span>
                  </button>
                </div>
                {fileLinks.length > 0 || issueLinks.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-5">
                    {fileLinks.map((fl) => {
                      const missing = isFileLinkMissing(fl);
                      const sameRepo = normalizeRepoPath(fl.repoPath) === normCurrentRepo;
                      return (
                        <button
                          key={`${fl.repoPath}::${fl.path}`}
                          type="button"
                          onClick={() => onJumpToFile(fl, !missing)}
                          title={`${sameRepo ? '' : `[${getFolderName(fl.repoPath)}] `}${fl.path}${missing ? ' (삭제됨)' : ''}`}
                          className={`inline-flex max-w-[180px] items-center gap-1 rounded border px-1.5 py-[1px] font-mono-code text-[10.5px] cursor-pointer ${
                            missing
                              ? 'border-[var(--ui-border)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] line-through'
                              : 'border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-soft)] hover:border-[var(--ui-primary)] hover:text-[var(--ui-primary)]'
                          }`}
                        >
                          <FileCode2 className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">
                            {sameRepo ? '' : `${getFolderName(fl.repoPath)}:`}
                            {getBaseName(fl.path)}
                          </span>
                          {missing ? <span className="no-underline shrink-0">삭제됨</span> : null}
                        </button>
                      );
                    })}
                    {issueLinks.map((il) => {
                      const info = resolveIssueDisplay(il);
                      return (
                        <button
                          key={`${il.remoteSlug || il.repoPath || ''}::${il.number}`}
                          type="button"
                          onClick={() => onJumpToIssue(il)}
                          title={`${info.title}${info.isClosed ? ' (닫힘)' : ''}`}
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] font-mono-code text-[10.5px] cursor-pointer ${
                            info.isClosed
                              ? 'border-[var(--ui-border)] bg-[var(--ui-subtle)] text-[var(--ui-muted)]'
                              : 'border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] text-[var(--ui-ok)] hover:underline'
                          }`}
                        >
                          <CircleDot className="h-2.5 w-2.5 shrink-0" />
                          <span>#{il.number}</span>
                          {info.isClosed ? <span>닫힘</span> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Developer Utility Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--ui-border)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {activeNote ? (
            <>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={!canJumpToIssue}
                title={
                  canJumpToIssue
                    ? '이 메모를 제목·본문이 채워진 GitHub 이슈 초안으로 열기'
                    : 'GitHub 원격 저장소가 연결된 워크스페이스에서만 이슈로 승격할 수 있습니다'
                }
                onClick={() => onPromoteToIssue(activeNote)}
              >
                <ArrowUpRight className="h-3 w-3" />
                이슈로 승격
              </Button>
              <div ref={linkMenuRef} className="relative">
                <Button
                  type="button"
                  variant={linkMenuOpen ? 'secondary' : 'outline'}
                  size="sm"
                  aria-expanded={linkMenuOpen}
                  onClick={() => {
                    setLinkSearch('');
                    setLinkMenuOpen((prev) => !prev);
                  }}
                >
                  <Link2 className="h-3 w-3" />
                  연결 +
                </Button>
                {linkMenuOpen ? (
                  <div
                    role="dialog"
                    aria-label="메모에 파일 또는 이슈 연결"
                    className="absolute left-0 top-full z-40 mt-1.5 w-72 max-w-[calc(100vw-24px)] rounded-lg border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-2.5 text-xs shadow-lg space-y-2"
                  >
                    <div className="grid grid-cols-2 gap-1 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5">
                      <button
                        type="button"
                        aria-pressed={linkTab === 'file'}
                        onClick={() => {
                          setLinkTab('file');
                          setLinkSearch('');
                        }}
                        className={`rounded px-2 py-1 text-[11.5px] cursor-pointer ${
                          linkTab === 'file'
                            ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                            : 'text-[var(--ui-muted)]'
                        }`}
                      >
                        파일 연결
                      </button>
                      <button
                        type="button"
                        aria-pressed={linkTab === 'issue'}
                        onClick={() => {
                          setLinkTab('issue');
                          setLinkSearch('');
                        }}
                        className={`rounded px-2 py-1 text-[11.5px] cursor-pointer ${
                          linkTab === 'issue'
                            ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                            : 'text-[var(--ui-muted)]'
                        }`}
                      >
                        이슈 연결
                      </button>
                    </div>

                    {linkTab === 'file' ? (
                      <div className="space-y-2">
                        {repoPath && activeFilePath ? (
                          <button
                            type="button"
                            onClick={() => {
                              onLinkFile(activeNote.id, { repoPath, path: activeFilePath });
                              setLinkMenuOpen(false);
                              onNotify(`파일을 연결했습니다: ${activeFilePath}`);
                            }}
                            className="flex w-full items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--ui-primary)] hover:brightness-105 cursor-pointer"
                          >
                            <FileCode2 className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">현재 파일: {activeFilePath}</span>
                          </button>
                        ) : null}
                        <Input
                          value={linkSearch}
                          onChange={(e) => setLinkSearch(e.target.value)}
                          placeholder="파일명 또는 경로 검색…"
                          aria-label="연결할 파일 검색"
                          className="h-7 text-xs"
                          autoFocus
                        />
                        <div className="max-h-40 space-y-0.5 overflow-y-auto">
                          {fileSearchLoading ? (
                            <div className="px-2 py-2 text-[11px] text-[var(--ui-muted)]">
                              검색 중…
                            </div>
                          ) : fileSearchResults.length === 0 ? (
                            <div className="px-2 py-2 text-[11px] text-[var(--ui-muted)]">
                              {linkSearch.trim()
                                ? '일치하는 파일이 없습니다.'
                                : '파일 이름을 입력해 검색하세요.'}
                            </div>
                          ) : (
                            fileSearchResults.map((res) => (
                              <button
                                key={res.path}
                                type="button"
                                disabled={!repoPath}
                                onClick={() => {
                                  if (!repoPath) return;
                                  onLinkFile(activeNote.id, { repoPath, path: res.path });
                                  setLinkMenuOpen(false);
                                  onNotify(`파일을 연결했습니다: ${res.path}`);
                                }}
                                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-[var(--ui-hover)] cursor-pointer"
                              >
                                <FileCode2 className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
                                <span className="font-mono-code truncate text-[11px]">
                                  {res.path}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    ) : !canJumpToIssue ? (
                      <div className="px-1 py-2 text-[11px] text-[var(--ui-muted)]">
                        GitHub 원격 저장소가 연결된 워크스페이스에서만 이슈를 연결할 수 있습니다.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {branchIssueNumber ? (
                          <button
                            type="button"
                            onClick={() => {
                              const matched = issues.find((i) => i.number === branchIssueNumber);
                              onLinkIssue(activeNote.id, {
                                number: branchIssueNumber,
                                repoPath,
                                remoteSlug,
                                titleSnapshot: matched?.title ?? null,
                              });
                              setLinkMenuOpen(false);
                              onNotify(`#${branchIssueNumber} 이슈를 연결했습니다.`);
                            }}
                            className="flex w-full items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--ui-primary)] hover:brightness-105 cursor-pointer"
                          >
                            <CircleDot className="h-3.5 w-3.5 shrink-0" />
                            <span>현재 브랜치 이슈 #{branchIssueNumber}</span>
                          </button>
                        ) : null}
                        <Input
                          value={linkSearch}
                          onChange={(e) => setLinkSearch(e.target.value)}
                          placeholder="#번호 또는 제목 검색…"
                          aria-label="연결할 이슈 검색"
                          className="h-7 text-xs"
                          autoFocus
                        />
                        <div className="max-h-40 space-y-0.5 overflow-y-auto">
                          {filteredIssuesForLink.length === 0 ? (
                            <div className="px-2 py-2 text-[11px] text-[var(--ui-muted)]">
                              일치하는 이슈가 없습니다.
                            </div>
                          ) : (
                            filteredIssuesForLink.map((iss) => {
                              const isClosed = String(iss.state).toUpperCase() === 'CLOSED';
                              return (
                                <button
                                  key={iss.number}
                                  type="button"
                                  onClick={() => {
                                    onLinkIssue(activeNote.id, {
                                      number: iss.number,
                                      repoPath,
                                      remoteSlug,
                                      titleSnapshot: iss.title,
                                    });
                                    setLinkMenuOpen(false);
                                    onNotify(`#${iss.number} 이슈를 연결했습니다.`);
                                  }}
                                  className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-[var(--ui-hover)] cursor-pointer"
                                >
                                  <CircleDot
                                    className={`h-3 w-3 shrink-0 ${
                                      isClosed ? 'text-[var(--ui-muted)]' : 'text-[var(--ui-ok)]'
                                    }`}
                                  />
                                  <span className="font-mono-code shrink-0 text-[10.5px] text-[var(--ui-muted)]">
                                    #{iss.number}
                                  </span>
                                  <span className="truncate text-[11px]">{iss.title}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          <Button
            type="button"
            variant={searchOpen ? 'default' : 'outline'}
            size="sm"
            onClick={() => {
              const next = !searchOpen;
              setSearchOpen(next);
              if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
              else viewRef.current?.focus();
            }}
            title="검색 및 일괄 바꾸기 (Cmd/Ctrl+F, Cmd/Ctrl+H)"
          >
            <Search className="h-3 w-3" />
            검색/바꾸기
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => formatJson(true)}
            title="JSON 2칸 들여쓰기 정렬 (선택 영역 또는 전체)"
          >
            <Braces className="h-3 w-3" />
            JSON 정렬
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => formatJson(false)}
            title="JSON 공백 제거 압축 (선택 영역 또는 전체)"
          >
            <Minimize2 className="h-3 w-3" />
            JSON 압축
          </Button>
          <Button
            type="button"
            variant={showTools ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setShowTools((prev) => !prev)}
          >
            <Wand2 className="h-3 w-3" />
            텍스트 도구
          </Button>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={showShortcuts ? 'secondary' : 'ghost'}
            size="icon"
            title="여러 줄 포커스 / 편집 단축키 안내"
            onClick={() => setShowShortcuts((prev) => !prev)}
          >
            <Keyboard className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="전체 복사"
            onClick={async () => {
              const text = viewRef.current?.state.doc.toString() ?? '';
              await copyAndNotify(text, '메모 내용을 복사했습니다.', onNotify);
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Active Memo Linked Files & Issues Strip */}
      {activeNote && countNoteLinks(activeNote) > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1.5 text-[11px]">
          {(activeNote.links?.files || []).map((fl) => {
            const missing = isFileLinkMissing(fl);
            const sameRepo = normalizeRepoPath(fl.repoPath) === normCurrentRepo;
            return (
              <span
                key={`${fl.repoPath}::${fl.path}`}
                className={`inline-flex max-w-[220px] items-center gap-1 rounded border pl-1.5 pr-0.5 py-[1px] font-mono-code ${
                  missing
                    ? 'border-[var(--ui-border)] bg-[var(--ui-card)] text-[var(--ui-muted)]'
                    : 'border-[var(--ui-border-strong)] bg-[var(--ui-card)] text-[var(--ui-fg)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onJumpToFile(fl, !missing)}
                  title={`${sameRepo ? '' : `[${getFolderName(fl.repoPath)}] `}${fl.path}${missing ? ' (삭제됨)' : ''}`}
                  className={`inline-flex min-w-0 items-center gap-1 cursor-pointer hover:text-[var(--ui-primary)] ${
                    missing ? 'line-through' : ''
                  }`}
                >
                  <FileCode2 className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {sameRepo ? '' : `${getFolderName(fl.repoPath)}:`}
                    {fl.path}
                  </span>
                  {missing ? (
                    <span className="shrink-0 rounded bg-[var(--ui-subtle)] px-1 text-[9.5px] no-underline text-[var(--ui-bad)]">
                      삭제됨
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  aria-label={`${fl.path} 연결 해제`}
                  onClick={() => onUnlinkFile(activeNote.id, fl)}
                  className="rounded p-0.5 text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-bad)] cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}
          {(activeNote.links?.issues || []).map((il) => {
            const info = resolveIssueDisplay(il);
            return (
              <span
                key={`${il.remoteSlug || il.repoPath || ''}::${il.number}`}
                className={`inline-flex max-w-[220px] items-center gap-1 rounded border pl-1.5 pr-0.5 py-[1px] ${
                  info.isClosed
                    ? 'border-[var(--ui-border)] bg-[var(--ui-card)] text-[var(--ui-muted)]'
                    : 'border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] text-[var(--ui-ok)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onJumpToIssue(il)}
                  title={`${info.title}${info.isClosed ? ' (닫힘)' : ''}`}
                  className="inline-flex min-w-0 items-center gap-1 cursor-pointer hover:underline"
                >
                  <CircleDot className="h-3 w-3 shrink-0" />
                  <span className="font-mono-code shrink-0">#{il.number}</span>
                  <span className="truncate text-[10.5px] text-[var(--ui-fg)]">{info.title}</span>
                  {info.isClosed ? (
                    <span className="shrink-0 rounded bg-[var(--ui-subtle)] px-1 text-[9.5px] text-[var(--ui-muted)]">
                      닫힘
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  aria-label={`#${il.number} 연결 해제`}
                  onClick={() => onUnlinkIssue(activeNote.id, il)}
                  className="rounded p-0.5 text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-bad)] cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Extra Text Utility Strip */}
      {showTools ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform(
                (t) => Array.from(new Set(t.split(/\r?\n/))).join('\n'),
                '중복 줄을 제거했습니다.',
              )
            }
          >
            중복 줄 제거
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform(
                (t) =>
                  t
                    .split(/\r?\n/)
                    .sort((a, b) => a.localeCompare(b))
                    .join('\n'),
                '오름차순 정렬했습니다.',
              )
            }
          >
            줄 정렬 ↑
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform(
                (t) =>
                  t
                    .split(/\r?\n/)
                    .sort((a, b) => b.localeCompare(a))
                    .join('\n'),
                '내림차순 정렬했습니다.',
              )
            }
          >
            줄 정렬 ↓
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform(
                (t) =>
                  t
                    .split(/\r?\n/)
                    .filter((l) => l.trim().length > 0)
                    .join('\n'),
                '빈 줄을 제거했습니다.',
              )
            }
          >
            빈 줄 제거
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform(
                (t) =>
                  t
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .join('\n'),
                '각 줄의 앞뒤 공백을 정리했습니다.',
              )
            }
          >
            Trim
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => applyTransform((t) => utf8ToBase64(t), 'Base64로 인코딩했습니다.')}
          >
            Base64 인코드
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform((t) => {
                try {
                  return base64ToUtf8(t);
                } catch {
                  throw new Error('유효한 Base64 문자열이 아닙니다.');
                }
              }, 'Base64를 디코딩했습니다.')
            }
          >
            Base64 디코드
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => applyTransform((t) => encodeURIComponent(t), 'URL 인코딩했습니다.')}
          >
            URL 인코드
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              applyTransform((t) => {
                try {
                  return decodeURIComponent(t);
                } catch {
                  throw new Error('유효한 URL 인코딩 문자열이 아닙니다.');
                }
              }, 'URL 디코딩했습니다.')
            }
          >
            URL 디코드
          </Button>
        </div>
      ) : null}

      {/* Multi-cursor & Shortcut Guide */}
      {showShortcuts ? (
        <div className="shrink-0 space-y-1 border-b border-[var(--ui-border)] bg-[var(--ui-accent-soft)] px-3 py-2 text-[11px] text-[var(--ui-fg)]">
          <div className="flex items-center justify-between font-semibold">
            <span>여러 줄 포커스(멀티 커서) 및 편집 단축키</span>
            <button
              type="button"
              onClick={() => setShowShortcuts(false)}
              className="text-[var(--ui-muted)] hover:text-[var(--ui-fg)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-0.5 text-[11px] text-[var(--ui-soft)] sm:grid-cols-2">
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Cmd/Ctrl + D</code> : 다음
              동일 단어 추가 선택
            </div>
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Option/Alt + Click</code> :
              클릭 위치 커서 추가
            </div>
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Cmd/Ctrl + Alt + ↑/↓</code>{' '}
              : 위/아래 줄 커서 확장
            </div>
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Shift + Alt + I</code> :
              선택 줄 끝에 모두 커서 배치
            </div>
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Option/Alt + ↑/↓</code> :
              현재/선택 줄 이동
            </div>
            <div>
              <code className="font-mono-code text-[var(--ui-primary)]">Shift + Alt + ↓</code> :
              현재/선택 줄 아래로 복제
            </div>
          </div>
        </div>
      ) : null}

      {/* Search & Replace Panel */}
      {searchOpen ? (
        <div className="shrink-0 space-y-1.5 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--ui-muted)]" />
              <Input
                ref={searchInputRef}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const view = viewRef.current;
                    if (!view) return;
                    if (e.shiftKey) findPrevious(view);
                    else findNext(view);
                    recomputeSearch();
                  } else if (e.key === 'Escape') {
                    setSearchOpen(false);
                    viewRef.current?.focus();
                  }
                }}
                placeholder="찾기…"
                className="h-7 pl-7 text-xs"
              />
            </div>

            <Button
              type="button"
              variant={caseSensitive ? 'default' : 'outline'}
              size="sm"
              className="h-7 px-2 font-mono-code"
              title="대소문자 구분"
              onClick={() => setCaseSensitive((prev) => !prev)}
            >
              Aa
            </Button>
            <Button
              type="button"
              variant={useRegexp ? 'default' : 'outline'}
              size="sm"
              className="h-7 px-2 font-mono-code"
              title="정규식 사용"
              onClick={() => setUseRegexp((prev) => !prev)}
            >
              .*
            </Button>

            <span className="font-mono-code tabular min-w-[44px] text-center text-[11px] text-[var(--ui-muted)]">
              {matchStats.regexError
                ? '오류'
                : searchText
                  ? `${matchStats.current}/${matchStats.total}`
                  : '0/0'}
            </span>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="이전 찾기"
              onClick={() => {
                if (viewRef.current) {
                  findPrevious(viewRef.current);
                  recomputeSearch();
                }
              }}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="다음 찾기"
              onClick={() => {
                if (viewRef.current) {
                  findNext(viewRef.current);
                  recomputeSearch();
                }
              }}
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant={replaceOpen ? 'secondary' : 'ghost'}
              size="icon"
              className="h-7 w-7"
              title="바꾸기 토글"
              onClick={() => setReplaceOpen((prev) => !prev)}
            >
              <Replace className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="닫기"
              onClick={() => {
                setSearchOpen(false);
                viewRef.current?.focus();
              }}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>

          {replaceOpen ? (
            <div className="flex items-center gap-1.5">
              <Input
                ref={replaceInputRef}
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && viewRef.current) {
                    e.preventDefault();
                    replaceNext(viewRef.current);
                    recomputeSearch();
                  } else if (e.key === 'Escape') {
                    setSearchOpen(false);
                    viewRef.current?.focus();
                  }
                }}
                placeholder="바꿀 텍스트…"
                className="h-7 flex-1 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7"
                disabled={!searchText || matchStats.regexError}
                onClick={() => {
                  if (viewRef.current) {
                    replaceNext(viewRef.current);
                    recomputeSearch();
                  }
                }}
              >
                바꾸기
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-7"
                disabled={!searchText || matchStats.regexError}
                onClick={() => {
                  if (viewRef.current) {
                    const count = matchStats.total;
                    replaceAll(viewRef.current);
                    recomputeSearch();
                    onNotify(`${count}건 일괄 바꾸기를 완료했습니다.`);
                  }
                }}
              >
                <Check className="h-3 w-3" />
                일괄 바꾸기
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* CodeMirror 6 Editor Container */}
      <div ref={editorHostRef} className="min-h-0 flex-1 overflow-hidden" />

      {/* Bottom Status Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1 font-mono-code text-[11px] text-[var(--ui-muted)]">
        <div className="flex items-center gap-2.5">
          <span className="tabular">
            Ln {cursorInfo.line}, Col {cursorInfo.col}
          </span>
          {cursorInfo.cursors > 1 ? (
            <span className="rounded bg-[var(--ui-accent-soft)] px-1.5 py-0.5 font-medium text-[var(--ui-primary)]">
              커서 {cursorInfo.cursors}개
            </span>
          ) : null}
        </div>
        <div className="tabular flex items-center gap-2.5">
          <span>{cursorInfo.lines}줄</span>
          <span>{cursorInfo.chars}자</span>
        </div>
      </div>
    </div>
  );
}
