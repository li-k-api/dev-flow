import { EditorView } from '@codemirror/view';

// Shared look for CodeMirror editors in the hub (memo editor, file code viewer).
export const EDITOR_THEME_SPEC: Parameters<typeof EditorView.theme>[0] = {
  '&': {
    height: '100%',
    backgroundColor: 'var(--ui-bg)',
    color: 'var(--ui-fg)',
    fontSize: '13px',
    fontFamily: 'var(--ui-font-mono)',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--ui-font-mono)',
    lineHeight: '1.55',
  },
  '.cm-content': {
    padding: '10px 0',
    caretColor: 'var(--ui-primary)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--ui-bg)',
    color: 'var(--ui-muted)',
    borderRight: '1px solid var(--ui-border)',
    userSelect: 'none',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--ui-subtle)',
    color: 'var(--ui-fg)',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--ui-fg) 4%, transparent)',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--ui-primary)',
    borderLeftWidth: '2px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 28%, transparent)',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 16%, transparent)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--ui-warn) 30%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--ui-warn) 55%, transparent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 42%, transparent)',
  },
  '.cm-panels': {
    display: 'none',
  },
};

export const MEMO_THEME = EditorView.theme(EDITOR_THEME_SPEC);
