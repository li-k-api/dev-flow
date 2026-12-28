import { type Extension, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  WidgetType,
} from '@codemirror/view';
import type { BlameCommitMeta } from '@/types';

export interface BlameOverlayData {
  commits: Record<string, BlameCommitMeta>;
  lineShas: string[];
  startLine: number;
}

/** Replace the blame overlay; pass null to hide and clear it. */
export const setBlameOverlay = StateEffect.define<BlameOverlayData | null>();

const blameDataField = StateField.define<BlameOverlayData | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setBlameOverlay)) {
        return effect.value;
      }
    }
    return value;
  },
});

export function formatRelativeBlameTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60 && diffSec >= 0) return '방금';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60 && diffMin >= 0) return `${diffMin}분`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24 && diffHour >= 0) return `${diffHour}시간`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30 && diffDay >= 0) return `${diffDay}일`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12 && diffMonth >= 0) return `${diffMonth}개월`;
  const diffYear = Math.floor(diffMonth / 12);
  return `${Math.max(1, diffYear)}년`;
}

function ageBucket(meta: BlameCommitMeta): number {
  if (meta.uncommitted) return -1;
  const ts = Date.parse(meta.authoredAt || '');
  if (Number.isNaN(ts)) return 3;
  const ageDays = (Date.now() - ts) / 86_400_000;
  if (ageDays < 7) return 0;
  if (ageDays < 30) return 1;
  if (ageDays < 180) return 2;
  return 3;
}

export function lookupBlameCommit(
  data: BlameOverlayData | null,
  lineNo: number,
): BlameCommitMeta | null {
  if (!data) return null;
  const idx = lineNo - data.startLine;
  if (idx < 0 || idx >= data.lineShas.length) return null;
  const sha = data.lineShas[idx];
  if (!sha) return null;
  return data.commits[sha] ?? null;
}

class BlameGutterMarker extends GutterMarker {
  constructor(
    readonly label: string,
    readonly titleText: string,
    readonly age: number,
    readonly isRunStart: boolean,
  ) {
    super();
  }

  eq(other: BlameGutterMarker) {
    return (
      other.label === this.label &&
      other.titleText === this.titleText &&
      other.age === this.age &&
      other.isRunStart === this.isRunStart
    );
  }

  toDOM() {
    const el = document.createElement('div');
    const ageClass = this.age === -1 ? 'cm-hub-blame-uncommitted' : `cm-hub-blame-age-${this.age}`;
    el.className = `cm-hub-blame-cell ${ageClass}${this.isRunStart ? ' cm-hub-blame-run-start' : ''}`;
    el.title = this.titleText;
    if (this.isRunStart && this.label) {
      const span = document.createElement('span');
      span.className = 'cm-hub-blame-label';
      span.textContent = this.label;
      el.appendChild(span);
    }
    return el;
  }
}

class InlineBlameWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly titleText: string,
    readonly lineNo: number,
    readonly onClick?: (lineNo: number) => void,
  ) {
    super();
  }

  eq(other: InlineBlameWidget) {
    return (
      other.text === this.text && other.titleText === this.titleText && other.lineNo === this.lineNo
    );
  }

  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-hub-blame-inline';
    span.textContent = this.text;
    span.title = this.titleText;
    span.setAttribute('aria-hidden', 'true');
    if (this.onClick) {
      span.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.onClick?.(this.lineNo);
      });
    }
    return span;
  }

  ignoreEvent() {
    return false;
  }
}

function buildInlineLabel(meta: BlameCommitMeta): { text: string; title: string } {
  const rel = meta.uncommitted ? '' : formatRelativeBlameTime(meta.authoredAt);
  const shortSummary = meta.summary.length > 42 ? `${meta.summary.slice(0, 39)}...` : meta.summary;
  const parts = [meta.authorName];
  if (rel) parts.push(`${rel} 전`);
  const head = parts.join(', ');
  const text = shortSummary ? `  ·  ${head} — ${shortSummary}` : `  ·  ${head}`;
  const titleParts = [meta.shortSha, meta.authorName];
  if (rel) titleParts.push(`${rel} 전`);
  if (meta.summary) titleParts.push(meta.summary);
  return { text, title: titleParts.join(' · ') };
}

const blameTheme = EditorView.theme({
  '.cm-hub-blame-gutter': {
    backgroundColor: 'var(--ui-bg)',
    borderRight: '1px solid var(--ui-border)',
  },
  '.cm-hub-blame-gutter .cm-gutterElement': {
    padding: '0',
    cursor: 'pointer',
  },
  '.cm-hub-blame-cell': {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    width: '116px',
    maxWidth: '116px',
    height: '100%',
    padding: '0 6px 0 7px',
    fontSize: '10.5px',
    lineHeight: '1',
    color: 'var(--ui-muted)',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
  },
  '.cm-hub-blame-cell::before': {
    content: '""',
    position: 'absolute',
    left: '0',
    top: '0',
    bottom: '0',
    width: '2px',
  },
  '.cm-hub-blame-uncommitted::before': {
    backgroundColor: 'var(--ui-changed)',
  },
  '.cm-hub-blame-age-0::before': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 75%, transparent)',
  },
  '.cm-hub-blame-age-1::before': {
    backgroundColor: 'color-mix(in srgb, var(--ui-primary) 45%, transparent)',
  },
  '.cm-hub-blame-age-2::before': {
    backgroundColor: 'color-mix(in srgb, var(--ui-fg) 24%, transparent)',
  },
  '.cm-hub-blame-age-3::before': {
    backgroundColor: 'color-mix(in srgb, var(--ui-fg) 10%, transparent)',
  },
  '.cm-hub-blame-run-start': {
    borderTop: '1px solid color-mix(in srgb, var(--ui-fg) 6%, transparent)',
  },
  '.cm-hub-blame-cell:hover': {
    backgroundColor: 'var(--ui-hover)',
    color: 'var(--ui-fg)',
  },
  '.cm-hub-blame-label': {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-hub-blame-inline': {
    color: 'color-mix(in srgb, var(--ui-muted) 72%, transparent)',
    fontStyle: 'italic',
    fontSize: '11px',
    userSelect: 'none',
    cursor: 'pointer',
    whiteSpace: 'pre',
  },
  '.cm-hub-blame-inline:hover': {
    color: 'var(--ui-primary)',
  },
});

export function blameOverlay({
  onSelectLine,
}: {
  onSelectLine?: (lineNo: number) => void;
} = {}): Extension {
  const inlineField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(deco, tr) {
      const data = tr.state.field(blameDataField);
      if (!data) return Decoration.none;
      if (!tr.selection && !tr.docChanged && !tr.effects.some((e) => e.is(setBlameOverlay))) {
        return deco;
      }
      const line = tr.state.doc.lineAt(tr.state.selection.main.head);
      const meta = lookupBlameCommit(data, line.number);
      if (!meta) return Decoration.none;
      const { text, title } = buildInlineLabel(meta);
      return Decoration.set([
        Decoration.widget({
          widget: new InlineBlameWidget(text, title, line.number, onSelectLine),
          side: 1,
        }).range(line.to),
      ]);
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return [
    blameDataField,
    inlineField,
    gutter({
      class: 'cm-hub-blame-gutter',
      renderEmptyElements: false,
      lineMarker(view, line) {
        const data = view.state.field(blameDataField);
        if (!data) return null;
        const lineNo = view.state.doc.lineAt(line.from).number;
        const meta = lookupBlameCommit(data, lineNo);
        if (!meta) return null;
        const prevMeta = lineNo > data.startLine ? lookupBlameCommit(data, lineNo - 1) : null;
        const isRunStart = !prevMeta || prevMeta.sha !== meta.sha;
        const rel = meta.uncommitted ? '' : formatRelativeBlameTime(meta.authoredAt);
        const authorShort = meta.authorName.split(/\s+/)[0] || meta.authorName;
        const label = meta.uncommitted ? '미커밋' : rel ? `${authorShort} · ${rel}` : authorShort;
        const titleParts = [meta.shortSha, meta.authorName];
        if (rel) titleParts.push(`${rel} 전`);
        if (meta.summary) titleParts.push(meta.summary);
        return new BlameGutterMarker(label, titleParts.join(' · '), ageBucket(meta), isRunStart);
      },
      lineMarkerChange: (update) =>
        update.transactions.some((tr) => tr.effects.some((e) => e.is(setBlameOverlay))),
      domEventHandlers: {
        mousedown: (view, block, event) => {
          const ev = event as MouseEvent;
          if (ev.button !== 0 || !onSelectLine) return false;
          const data = view.state.field(blameDataField);
          if (!data) return false;
          const lineNo = view.state.doc.lineAt(block.from).number;
          if (!lookupBlameCommit(data, lineNo)) return false;
          ev.preventDefault();
          view.dispatch({
            selection: { anchor: view.state.doc.line(lineNo).from },
          });
          view.focus();
          onSelectLine(lineNo);
          return true;
        },
      },
    }),
    blameTheme,
  ];
}
