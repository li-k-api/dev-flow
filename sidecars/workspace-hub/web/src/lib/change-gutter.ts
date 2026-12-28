import { type Extension, StateEffect, StateField } from '@codemirror/state';
import { EditorView, GutterMarker, gutter } from '@codemirror/view';
import type { ChangedLines } from '../../../../../src/diff-lines.mjs';

/**
 * Editor-style change bars next to the line numbers: green = added, orange = modified,
 * a red notch = lines were removed right above (or, on the last line, below).
 */

interface LineMarks {
  kind: Map<number, 'added' | 'modified'>;
  deletedAbove: Set<number>;
  deletedAtEnd: boolean;
}

const EMPTY: LineMarks = { kind: new Map(), deletedAbove: new Set(), deletedAtEnd: false };

/** Replace the change markers; pass null to clear them. */
export const setLineChanges = StateEffect.define<ChangedLines | null>();

const lineMarksField = StateField.define<LineMarks>({
  create: () => EMPTY,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setLineChanges)) continue;
      const changes = effect.value;
      if (!changes) return EMPTY;
      const lastLine = tr.state.doc.lines;
      const kind = new Map<number, 'added' | 'modified'>();
      for (const n of changes.added) kind.set(n, 'added');
      for (const n of changes.modified) kind.set(n, 'modified');
      const deletedAbove = new Set(changes.deletedBefore.filter((n) => n <= lastLine));
      return { kind, deletedAbove, deletedAtEnd: changes.deletedBefore.some((n) => n > lastLine) };
    }
    return value;
  },
});

const TITLES = { added: '추가된 줄', modified: '수정된 줄' } as const;

class ChangeMarker extends GutterMarker {
  constructor(
    readonly kind: 'added' | 'modified' | null,
    readonly deleted: 'above' | 'below' | null,
  ) {
    super();
  }

  eq(other: ChangeMarker) {
    return other.kind === this.kind && other.deleted === this.deleted;
  }

  toDOM() {
    const el = document.createElement('div');
    el.className = [
      'cm-hub-chg',
      this.kind && `cm-hub-chg-${this.kind}`,
      this.deleted && `cm-hub-chg-del-${this.deleted}`,
    ]
      .filter(Boolean)
      .join(' ');
    const titles = [this.kind && TITLES[this.kind], this.deleted && '삭제된 줄 있음'].filter(
      Boolean,
    );
    if (titles.length) el.title = titles.join(' · ');
    return el;
  }
}

const markerCache = new Map<string, ChangeMarker>();
function markerFor(kind: ChangeMarker['kind'], deleted: ChangeMarker['deleted']): ChangeMarker {
  const key = `${kind}:${deleted}`;
  let marker = markerCache.get(key);
  if (!marker) {
    marker = new ChangeMarker(kind, deleted);
    markerCache.set(key, marker);
  }
  return marker;
}

const changeTheme = EditorView.theme({
  '.cm-hub-chg-gutter .cm-gutterElement': {
    padding: '0',
    width: '5px',
  },
  '.cm-hub-chg': {
    position: 'relative',
    height: '100%',
  },
  '.cm-hub-chg-added::after, .cm-hub-chg-modified::after': {
    content: '""',
    position: 'absolute',
    top: '0',
    bottom: '0',
    left: '1px',
    width: '3px',
  },
  '.cm-hub-chg-added::after': { backgroundColor: 'var(--ui-ok)' },
  '.cm-hub-chg-modified::after': { backgroundColor: 'var(--ui-changed)' },
  '.cm-hub-chg-del-above::before, .cm-hub-chg-del-below::before': {
    content: '""',
    position: 'absolute',
    left: '0',
    width: '0',
    height: '0',
    borderTop: '4px solid transparent',
    borderBottom: '4px solid transparent',
    borderLeft: '5px solid var(--ui-bad)',
  },
  '.cm-hub-chg-del-above::before': { top: '-4px' },
  '.cm-hub-chg-del-below::before': { bottom: '-4px' },
});

/** Add to an editor's extensions (after lineNumbers()) and feed it with setLineChanges. */
export function changeGutter(): Extension {
  return [
    lineMarksField,
    gutter({
      class: 'cm-hub-chg-gutter',
      lineMarker(view, line) {
        const marks = view.state.field(lineMarksField);
        if (marks === EMPTY) return null;
        const n = view.state.doc.lineAt(line.from).number;
        const kind = marks.kind.get(n) ?? null;
        const deleted = marks.deletedAbove.has(n)
          ? 'above'
          : marks.deletedAtEnd && n === view.state.doc.lines
            ? 'below'
            : null;
        return kind || deleted ? markerFor(kind, deleted) : null;
      },
      lineMarkerChange: (update) =>
        update.transactions.some((tr) => tr.effects.some((e) => e.is(setLineChanges))),
      initialSpacer: () => markerFor('added', null),
    }),
    changeTheme,
  ];
}
