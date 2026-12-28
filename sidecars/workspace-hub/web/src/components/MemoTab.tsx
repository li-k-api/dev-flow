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
  Braces,
  Check,
  Copy,
  Keyboard,
  Minimize2,
  Pencil,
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
import type { MemoNote, MemosState } from '@/types';
import {
  createMemoPersistCoordinator,
  type MemoPersistCoordinator,
} from '../../../../../src/memo-persist.mjs';
import { parseJsonc } from '../../../../../src/preview-parsers.mjs';

interface MemoTabProps {
  onNotify: (msg: string, isError?: boolean) => void;
  requestedMemoId?: { id: string; seq: number } | null;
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

export function MemoTab({ onNotify, requestedMemoId = null }: MemoTabProps) {
  const [notes, setNotes] = useState<MemoNote[]>([
    { id: 'memo-1', title: '메모 1', content: '', updatedAt: new Date().toISOString() },
  ]);
  const [activeId, setActiveId] = useState('memo-1');
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');

  // Rename state
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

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
  const loadedRef = useRef(false);
  const syncingDocRef = useRef(false);
  const persistCoordinatorRef = useRef<MemoPersistCoordinator<MemoNote> | null>(null);
  if (persistCoordinatorRef.current === null) {
    persistCoordinatorRef.current = createMemoPersistCoordinator<MemoNote>({
      persist: async (nextNotes, nextActiveId) => {
        await apiFetch('/api/memos', {
          method: 'PUT',
          body: JSON.stringify({ activeId: nextActiveId, notes: nextNotes }),
        });
      },
      onStatusChange: (status) => {
        setSaveStatus(status);
      },
    });
  }
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const lastRequestedMemoSeqRef = useRef<number>(-1);
  const pendingMemoIdRef = useRef<string | null>(null);
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const searchTextRef = useRef(searchText);
  searchTextRef.current = searchText;
  const isJsonLangRef = useRef(false);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeId) || notes[0] || null,
    [notes, activeId],
  );

  const flushPersist = useCallback((nextNotes: MemoNote[], nextActiveId: string) => {
    if (!loadedRef.current) return;
    void persistCoordinatorRef.current?.flushNow(nextNotes, nextActiveId);
  }, []);

  const schedulePersist = useCallback((nextNotes: MemoNote[], nextActiveId: string) => {
    if (!loadedRef.current) return;
    persistCoordinatorRef.current?.schedule(nextNotes, nextActiveId);
  }, []);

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
            const currentId = activeIdRef.current;
            const now = new Date().toISOString();
            const nextNotes = notesRef.current.map((n) =>
              n.id === currentId ? { ...n, content: nextText, updatedAt: now } : n,
            );
            notesRef.current = nextNotes;
            setNotes(nextNotes);
            syncLanguageExtension(update.view, nextText);
            schedulePersist(nextNotes, currentId);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    updateCursorStats(view);

    return () => {
      void persistCoordinatorRef.current?.dispose({ flush: loadedRef.current });
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Load persisted memos on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<MemosState>('/api/memos');
        if (cancelled) return;
        const nextNotes =
          Array.isArray(data.notes) && data.notes.length > 0
            ? data.notes
            : [{ id: 'memo-1', title: '메모 1', content: '', updatedAt: new Date().toISOString() }];
        const nextActive =
          pendingMemoIdRef.current && nextNotes.some((n) => n.id === pendingMemoIdRef.current)
            ? pendingMemoIdRef.current
            : nextNotes.some((n) => n.id === data.activeId)
              ? data.activeId
              : nextNotes[0].id;
        pendingMemoIdRef.current = null;
        persistCoordinatorRef.current?.cancelPending();
        setNotes(nextNotes);
        setActiveId(nextActive);
        notesRef.current = nextNotes;
        activeIdRef.current = nextActive;
        loadedRef.current = true;

        const targetNote = nextNotes.find((n) => n.id === nextActive) || nextNotes[0];
        const view = viewRef.current;
        if (view && targetNote) {
          syncingDocRef.current = true;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: targetNote.content },
          });
          syncingDocRef.current = false;
          syncLanguageExtension(view, targetNote.content);
          updateCursorStats(view);
        }
      } catch {
        loadedRef.current = true;
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [syncLanguageExtension, updateCursorStats]);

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
    const currentId = activeIdRef.current;
    const currentNotes = notesRef.current;
    if (nextId === currentId) return;
    const target = currentNotes.find((n) => n.id === nextId);
    if (!target) return;
    setActiveId(nextId);
    activeIdRef.current = nextId;
    setRenaming(false);

    const view = viewRef.current;
    if (view) {
      syncingDocRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: target.content },
        selection: EditorSelection.cursor(0),
      });
      syncingDocRef.current = false;
      syncLanguageExtension(view, target.content);
      updateCursorStats(view);
      view.focus();
    }
    flushPersist(currentNotes, nextId);
  };

  // Switch note when requested externally (e.g. from the command palette).
  useEffect(() => {
    if (!requestedMemoId || requestedMemoId.seq === lastRequestedMemoSeqRef.current) return;
    lastRequestedMemoSeqRef.current = requestedMemoId.seq;
    if (!loadedRef.current) {
      pendingMemoIdRef.current = requestedMemoId.id;
      return;
    }
    const target = notesRef.current.find((n) => n.id === requestedMemoId.id);
    if (!target || target.id === activeIdRef.current) return;
    setActiveId(target.id);
    activeIdRef.current = target.id;
    setRenaming(false);
    const view = viewRef.current;
    if (view) {
      syncingDocRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: target.content },
        selection: EditorSelection.cursor(0),
      });
      syncingDocRef.current = false;
      syncLanguageExtension(view, target.content);
      updateCursorStats(view);
      view.focus();
    }
    flushPersist(notesRef.current, target.id);
  }, [requestedMemoId, syncLanguageExtension, updateCursorStats, flushPersist]);

  const handleAddNote = () => {
    const currentNotes = notesRef.current;
    const newId = `memo-${Date.now().toString(36)}`;
    const newNote: MemoNote = {
      id: newId,
      title: `메모 ${currentNotes.length + 1}`,
      content: '',
      updatedAt: new Date().toISOString(),
    };
    const nextNotes = [...currentNotes, newNote];
    setNotes(nextNotes);
    notesRef.current = nextNotes;
    setActiveId(newId);
    activeIdRef.current = newId;
    setRenaming(false);

    const view = viewRef.current;
    if (view) {
      syncingDocRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: '' },
        selection: EditorSelection.cursor(0),
      });
      syncingDocRef.current = false;
      syncLanguageExtension(view, '');
      updateCursorStats(view);
      view.focus();
    }
    flushPersist(nextNotes, newId);
  };

  const handleDeleteNote = () => {
    const currentNotes = notesRef.current;
    const currentId = activeIdRef.current;
    if (currentNotes.length <= 1) return;
    const nextNotes = currentNotes.filter((n) => n.id !== currentId);
    const nextActive = nextNotes[0].id;
    setNotes(nextNotes);
    notesRef.current = nextNotes;
    setActiveId(nextActive);
    activeIdRef.current = nextActive;
    setRenaming(false);

    const view = viewRef.current;
    if (view) {
      syncingDocRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: nextNotes[0].content },
        selection: EditorSelection.cursor(0),
      });
      syncingDocRef.current = false;
      syncLanguageExtension(view, nextNotes[0].content);
      updateCursorStats(view);
    }
    flushPersist(nextNotes, nextActive);
  };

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
          {renaming && activeNote ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const currentId = activeIdRef.current;
                const currentNotes = notesRef.current;
                const currentNote = currentNotes.find((n) => n.id === currentId) || activeNote;
                const clean = renameDraft.trim() || currentNote.title;
                const nextNotes = currentNotes.map((n) =>
                  n.id === currentId
                    ? { ...n, title: clean, updatedAt: new Date().toISOString() }
                    : n,
                );
                setNotes(nextNotes);
                notesRef.current = nextNotes;
                setRenaming(false);
                flushPersist(nextNotes, currentId);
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
            notes.map((note) => {
              const active = note.id === activeId;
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
                  className={`shrink-0 rounded px-2 py-0.5 text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border border-[var(--ui-border-strong)] bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  {note.title}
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

      {/* Developer Utility Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--ui-border)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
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
