import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  selectAll,
} from '@codemirror/commands';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
  Transaction,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { Copy, MessageSquarePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { findMatchRanges } from '@/components/DocumentFindBar';
import { ContextMenu, MenuItem } from '@/components/ui/context-menu';
import { type BlameOverlayData, blameOverlay, setBlameOverlay } from '@/lib/blame-overlay';
import { changeGutter, setLineChanges } from '@/lib/change-gutter';
import { EDITOR_THEME_SPEC } from '@/lib/codemirror-theme';
import { copyTextToClipboard } from '@/lib/sidecar';
import type { ChangedLines } from '../../../../../src/diff-lines.mjs';

interface CodeViewerProps {
  content: string;
  filePath: string;
  /** Whether the File tab is the visible tab; Cmd+A is only captured then. */
  active: boolean;
  /** 1-based inclusive line range to tint (e.g. from the HTML component picker). */
  highlightRange: { start: number; end: number } | null;
  /** Empty string when the find bar is closed. */
  findQuery: string;
  findCaseSensitive: boolean;
  /** Index of the active match across the whole file, or -1. */
  findActiveIndex: number;
  /** Added / modified / deleted lines versus the last commit, shown next to the line numbers. */
  lineChanges?: ChangedLines | null;
  /** Per-line git blame overlay data; pass null to hide the blame gutter and inline hint. */
  blameData?: BlameOverlayData | null;
  /** Called when the cursor moves to a different 1-based line number. */
  onActiveLineChange?: (lineNo: number) => void;
  /** Called when the user clicks a line in the blame gutter or inline blame hint. */
  onBlameLineClick?: (lineNo: number) => void;
  /** Reports how many find matches the file has, so the find bar can show "n / total". */
  onFindMatchCountChange?: (total: number) => void;
  /** Allow typing; otherwise the file is read-only. */
  editable?: boolean;
  /** Called with the full text after each edit the user makes (not for prop-driven updates). */
  onChange?: (text: string) => void;
  /** Cmd/Ctrl+S while the editor has focus. */
  onSave?: () => void;
  /** Click a line number (Shift+click for a range): selects those lines and reports them. */
  onLineNumberClick?: (range: { startLine: number; endLine: number }) => void;
  /** Cmd/Ctrl+L or the right-click menu: attach the selected lines to the chat. */
  onAttachSelection?: (selection: CodeSelection) => void;
}

export interface CodeSelection {
  startLine: number;
  endLine: number;
  text: string;
}

/** The main selection as whole lines; an empty selection means the cursor's line. */
function readSelection(view: EditorView): CodeSelection {
  const { state } = view;
  const range = state.selection.main;
  const startLine = state.doc.lineAt(range.from);
  // A selection ending at column 0 of the next line doesn't include that line.
  const endPos =
    range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
  const endLine = state.doc.lineAt(Math.max(range.from, endPos));
  const text = range.empty ? startLine.text : state.sliceDoc(range.from, range.to);
  return { startLine: startLine.number, endLine: endLine.number, text };
}

const VIEWER_THEME = EditorView.theme({
  ...EDITOR_THEME_SPEC,
  '&': {
    ...(EDITOR_THEME_SPEC['&'] as Record<string, string>),
    fontSize: '12px',
  },
  '.cm-content': {
    padding: '8px 0',
    caretColor: 'var(--ui-muted)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    cursor: 'pointer',
  },
  '.cm-lineNumbers .cm-gutterElement:hover': {
    color: 'var(--ui-primary)',
  },
  '.cm-hub-picked': {
    backgroundColor: 'var(--ui-accent-soft)',
  },
  '.cm-hub-find': {
    backgroundColor: 'color-mix(in srgb, var(--ui-warn) 30%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--ui-warn) 55%, transparent)',
    borderRadius: '2px',
  },
  '.cm-hub-find-active': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 42%, transparent)',
    outline: '1px solid var(--ui-primary)',
  },
});

/** Marks transactions that sync the document from props, so they aren't reported as user edits. */
const syncFromProps = Annotation.define<boolean>();

const EDITING_THEME = EditorView.theme({
  '.cm-content': { caretColor: 'var(--ui-primary)' },
  '.cm-cursor': { borderLeftColor: 'var(--ui-primary)' },
});

function editModeExtensions(editable: boolean): Extension {
  return editable ? [highlightActiveLine(), EDITING_THEME] : EditorState.readOnly.of(true);
}

const LANGUAGE_BY_EXT: Record<string, () => Extension> = {
  json: () => json(),
  jsonc: () => json(),
  json5: () => json(),
  webmanifest: () => json(),
  js: () => javascript(),
  mjs: () => javascript(),
  cjs: () => javascript(),
  jsx: () => javascript({ jsx: true }),
  ts: () => javascript({ typescript: true }),
  mts: () => javascript({ typescript: true }),
  cts: () => javascript({ typescript: true }),
  tsx: () => javascript({ jsx: true, typescript: true }),
  css: () => css(),
  html: () => html(),
  htm: () => html(),
  svg: () => html(),
  md: () => markdown(),
  markdown: () => markdown(),
  mdx: () => markdown(),
};

function languageFor(filePath: string): Extension {
  const name = filePath.split('/').pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return LANGUAGE_BY_EXT[ext]?.() ?? [];
}

const setDecorations = StateEffect.define<DecorationSet>();

const decorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setDecorations)) next = effect.value;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const pickedLine = Decoration.line({ class: 'cm-hub-picked' });
const findMark = Decoration.mark({ class: 'cm-hub-find' });
const findMarkActive = Decoration.mark({ class: 'cm-hub-find cm-hub-find-active' });

interface MatchPos {
  from: number;
  to: number;
}

/** Every find match in document order. Matches never span lines, so scan line by line. */
function findAllMatches(state: EditorState, query: string, caseSensitive: boolean): MatchPos[] {
  if (!query) return [];
  const doc = state.doc;
  const matches: MatchPos[] = [];
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    for (const m of findMatchRanges(line.text, query, caseSensitive)) {
      matches.push({ from: line.from + m.start, to: line.from + m.end });
    }
  }
  return matches;
}

function buildDecorations(
  state: EditorState,
  highlightRange: CodeViewerProps['highlightRange'],
  matches: MatchPos[],
  activeIndex: number,
): DecorationSet {
  const doc = state.doc;
  const ranges: Range<Decoration>[] = [];

  if (highlightRange) {
    const start = Math.max(1, Math.min(highlightRange.start, doc.lines));
    const end = Math.max(start, Math.min(highlightRange.end, doc.lines));
    for (let n = start; n <= end; n += 1) {
      ranges.push(pickedLine.range(doc.line(n).from));
    }
  }

  matches.forEach((m, i) => {
    ranges.push((i === activeIndex ? findMarkActive : findMark).range(m.from, m.to));
  });

  return Decoration.set(ranges, true);
}

/** Replace only the differing middle of the document so scroll position survives reloads. */
function minimalChange(prev: string, next: string) {
  if (prev === next) return null;
  let start = 0;
  const maxStart = Math.min(prev.length, next.length);
  while (start < maxStart && prev.charCodeAt(start) === next.charCodeAt(start)) start += 1;
  let endPrev = prev.length;
  let endNext = next.length;
  while (
    endPrev > start &&
    endNext > start &&
    prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)
  ) {
    endPrev -= 1;
    endNext -= 1;
  }
  return { from: start, to: endPrev, insert: next.slice(start, endNext) };
}

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return true;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

export function CodeViewer({
  content,
  filePath,
  active,
  highlightRange,
  findQuery,
  findCaseSensitive,
  findActiveIndex,
  lineChanges = null,
  blameData = null,
  onActiveLineChange,
  onBlameLineClick,
  editable = false,
  onChange,
  onSave,
  onLineNumberClick,
  onFindMatchCountChange,
  onAttachSelection,
}: CodeViewerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onAttachRef = useRef(onAttachSelection);
  onAttachRef.current = onAttachSelection;
  const onFindCountRef = useRef(onFindMatchCountChange);
  onFindCountRef.current = onFindMatchCountChange;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onLineNumberClickRef = useRef(onLineNumberClick);
  onLineNumberClickRef.current = onLineNumberClick;
  const onActiveLineChangeRef = useRef(onActiveLineChange);
  onActiveLineChangeRef.current = onActiveLineChange;
  const onBlameLineClickRef = useRef(onBlameLineClick);
  onBlameLineClickRef.current = onBlameLineClick;
  const lastActiveLineRef = useRef<number>(1);
  /** First line of a Shift+click range: the last line number clicked without Shift. */
  const lineAnchorRef = useRef<number | null>(null);
  const editModeCompartmentRef = useRef(new Compartment());
  const matchesRef = useRef<MatchPos[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [activeSelection, setActiveSelection] = useState<CodeSelection | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());

  // Mount once; later props flow in through the effects below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is created once; content, editable and path updates go through the effects below
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        extensions: [
          lineNumbers({
            domEventHandlers: {
              mousedown: (v, block, event) => {
                const ev = event as MouseEvent;
                if (ev.button !== 0 || !onLineNumberClickRef.current) return false;
                const clicked = v.state.doc.lineAt(block.from).number;
                const anchor =
                  ev.shiftKey && lineAnchorRef.current !== null ? lineAnchorRef.current : clicked;
                if (!ev.shiftKey) lineAnchorRef.current = clicked;
                const anchorLine = Math.min(anchor, v.state.doc.lines);
                const startLine = Math.min(anchorLine, clicked);
                const endLine = Math.max(anchorLine, clicked);
                v.dispatch({
                  selection: {
                    anchor: v.state.doc.line(startLine).from,
                    head: v.state.doc.line(endLine).to,
                  },
                });
                // Keep keyboard focus in the editor (so Cmd+L / Cmd+C act on these lines);
                // the browser would otherwise move it off the editor on gutter mousedown.
                ev.preventDefault();
                v.focus();
                onLineNumberClickRef.current({ startLine, endLine });
                return true;
              },
            },
          }),
          changeGutter(),
          blameOverlay({
            onSelectLine: (lineNo) => onBlameLineClickRef.current?.(lineNo),
          }),
          highlightActiveLineGutter(),
          drawSelection(),
          bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          highlightSelectionMatches(),
          history(),
          editModeCompartmentRef.current.of(editModeExtensions(editable)),
          langCompartmentRef.current.of(languageFor(filePath)),
          decorationField,
          VIEWER_THEME,
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                if (!onSaveRef.current) return false;
                onSaveRef.current();
                return true;
              },
            },
            {
              key: 'Mod-l',
              preventDefault: true,
              run: (v) => {
                if (!onAttachRef.current) return false;
                onAttachRef.current(readSelection(v));
                return true;
              },
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) {
              const main = update.state.selection.main;
              setActiveSelection(main.empty ? null : readSelection(update.view));
              const lineNo = update.state.doc.lineAt(main.head).number;
              if (lineNo !== lastActiveLineRef.current) {
                lastActiveLineRef.current = lineNo;
                onActiveLineChangeRef.current?.(lineNo);
              }
            }
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(syncFromProps))) return;
            onChangeRef.current?.(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            contextmenu: (ev, v) => {
              if (!onAttachRef.current) return false;
              ev.preventDefault();
              // Right-clicking outside the selection moves the cursor there first.
              const pos = v.posAtCoords({ x: ev.clientX, y: ev.clientY });
              const main = v.state.selection.main;
              if (pos !== null && (main.empty || pos < main.from || pos > main.to)) {
                v.dispatch({ selection: { anchor: pos } });
              }
              setMenu({ x: ev.clientX, y: ev.clientY });
              return true;
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // CodeMirror stores lines joined by "\n", so compare against the same form.
    const change = minimalChange(view.state.doc.toString(), content.replace(/\r\n?/g, '\n'));
    if (change) {
      view.dispatch({
        changes: change,
        annotations: [syncFromProps.of(true), Transaction.addToHistory.of(false)],
      });
    }
  }, [content]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editModeCompartmentRef.current.reconfigure(editModeExtensions(editable)),
    });
  }, [editable]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: langCompartmentRef.current.reconfigure(languageFor(filePath)),
    });
  }, [filePath]);

  // Change bars follow the content: re-sent whenever the file text or its diff changes.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setLineChanges.of(lineChanges) });
  }, [content, lineChanges]);

  // Blame overlay is updated whenever blame data is toggled or refreshed.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setBlameOverlay.of(blameData ?? null) });
  }, [blameData]);

  // Scan the file only when the text or the query changes, and report the count.
  // Must run after the content effect above so it sees the updated document.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    matchesRef.current = findAllMatches(view.state, findQuery, findCaseSensitive);
    onFindCountRef.current?.(matchesRef.current.length);
  }, [content, findQuery, findCaseSensitive]);

  // Redraw highlights from the cached matches; moving between matches doesn't rescan.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const matches = matchesRef.current;
    const effects: StateEffect<unknown>[] = [
      setDecorations.of(buildDecorations(view.state, highlightRange, matches, findActiveIndex)),
    ];
    const active = matches[findActiveIndex];
    if (active) {
      effects.push(EditorView.scrollIntoView(active.from, { y: 'center' }));
    }
    view.dispatch({ effects });
  }, [content, highlightRange, findQuery, findCaseSensitive, findActiveIndex]);

  // Bring the picked lines into view when they change (e.g. "코드 보기 (L42)").
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !highlightRange) return;
    const lineNo = Math.max(1, Math.min(highlightRange.start, view.state.doc.lines));
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.doc.line(lineNo).from, { y: 'center' }),
    });
  }, [highlightRange]);

  // Cmd/Ctrl+A anywhere in the file view selects the file, not the whole side panel.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return;
      if (ev.key.toLowerCase() !== 'a') return;
      const view = viewRef.current;
      if (!view) return;
      const focused = document.activeElement;
      if (view.dom.contains(focused)) return; // CodeMirror's own keymap handles it
      if (isEditableTarget(focused)) return; // e.g. the find bar input
      ev.preventDefault();
      view.contentDOM.focus({ preventScroll: true });
      selectAll(view);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const selectionForMenu = menu && viewRef.current ? readSelection(viewRef.current) : null;
  const hasRangeSelection = Boolean(viewRef.current && !viewRef.current.state.selection.main.empty);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
      {onAttachSelection && activeSelection ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--ui-border)] bg-[var(--ui-card)] px-3 py-1.5 text-xs">
          <span className="font-mono-code tabular text-[11px] text-[var(--ui-muted)]">
            {activeSelection.endLine > activeSelection.startLine
              ? `L${activeSelection.startLine}-L${activeSelection.endLine} 선택됨`
              : `L${activeSelection.startLine} 선택됨`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void copyTextToClipboard(activeSelection.text);
                viewRef.current?.focus();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-2 text-[11.5px] font-medium text-[var(--ui-fg)] hover:bg-[var(--ui-hover)] cursor-pointer"
            >
              <Copy className="h-3 w-3" />
              복사
            </button>
            <button
              type="button"
              onClick={() => onAttachRef.current?.(activeSelection)}
              className="inline-flex h-7 items-center gap-1 rounded bg-[var(--ui-primary)] px-2.5 text-[11.5px] font-medium text-[var(--ui-primary-fg)] hover:opacity-90 cursor-pointer"
            >
              <MessageSquarePlus className="h-3 w-3" />
              채팅 첨부
            </button>
          </div>
        </div>
      ) : null}
      {menu && selectionForMenu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="코드 선택 메뉴"
          onClose={() => setMenu(null)}
          scrollContainer={viewRef.current?.scrollDOM ?? null}
          minWidthClassName="min-w-[220px]"
        >
          <MenuItem
            icon={<MessageSquarePlus className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
            shortcut={isMac ? '⌘L' : 'Ctrl+L'}
            onSelect={() => {
              setMenu(null);
              onAttachRef.current?.(selectionForMenu);
            }}
          >
            {selectionForMenu.endLine > selectionForMenu.startLine
              ? `L${selectionForMenu.startLine}-L${selectionForMenu.endLine} 컨텍스트로 첨부`
              : `L${selectionForMenu.startLine} 컨텍스트로 첨부`}
          </MenuItem>
          {hasRangeSelection ? (
            <MenuItem
              icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
              shortcut={isMac ? '⌘C' : 'Ctrl+C'}
              onSelect={() => {
                setMenu(null);
                void copyTextToClipboard(selectionForMenu.text);
                viewRef.current?.focus();
              }}
            >
              복사
            </MenuItem>
          ) : null}
        </ContextMenu>
      ) : null}
    </div>
  );
}
