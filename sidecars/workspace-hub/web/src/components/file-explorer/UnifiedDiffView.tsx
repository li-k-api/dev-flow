import { useEffect, useRef, useState } from 'react';
import { renderHighlightedText } from '@/components/DocumentFindBar';
import { Button } from '@/components/ui/button';
import { useScopedSelectAll } from '@/lib/preview-interactions';
import { findActiveDiffLineIndex } from '../../../../../../src/diff-lines.mjs';

const INITIAL_VISIBLE_LINES = 500;
const LOAD_MORE_LINES_STEP = 500;

/** Find-bar state for the diff: per-line match ranges and the global active match. */
export interface DiffFindState {
  query: string;
  caseSensitive: boolean;
  lineEntries: Array<{ ranges: Array<{ start: number; end: number }>; offset: number }>;
  activeIndex: number;
  setActiveRef: (el: HTMLElement | null) => void;
}

function diffLineClass(line: string): string {
  if (
    line.startsWith('+++') ||
    line.startsWith('---') ||
    line.startsWith('diff ') ||
    line.startsWith('index ')
  ) {
    return 'text-[var(--ui-muted)] bg-[var(--ui-subtle)] font-medium';
  }
  if (line.startsWith('@@')) return 'text-[var(--ui-primary)] bg-[var(--ui-accent-soft)]';
  if (line.startsWith('+')) {
    return 'text-[var(--ui-ok)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)]';
  }
  if (line.startsWith('-')) {
    return 'text-[var(--ui-bad)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)]';
  }
  return 'text-[var(--ui-soft)]';
}

/** A unified diff, one colored row per line, with optional find-bar highlighting. */
export function UnifiedDiffView({ lines, find }: { lines: string[]; find?: DiffFindState | null }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  useScopedSelectAll(containerRef);

  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_LINES);
  const [trackedLines, setTrackedLines] = useState(lines);
  if (lines !== trackedLines) {
    setTrackedLines(lines);
    setVisibleCount(INITIAL_VISIBLE_LINES);
  }

  const activeLineIndex = find ? findActiveDiffLineIndex(find.lineEntries, find.activeIndex) : -1;
  const effectiveVisibleCount = Math.min(
    lines.length,
    Math.max(visibleCount, activeLineIndex >= 0 ? activeLineIndex + LOAD_MORE_LINES_STEP : 0),
  );

  useEffect(() => {
    if (effectiveVisibleCount > visibleCount) {
      setVisibleCount(effectiveVisibleCount);
    }
  }, [effectiveVisibleCount, visibleCount]);

  const displayedLines = lines.slice(0, effectiveVisibleCount);
  const remaining = Math.max(0, lines.length - displayedLines.length);

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-auto bg-[var(--ui-bg)] py-2 font-mono-code text-[12px] leading-relaxed focus:outline-none"
    >
      {lines.length === 0 ? (
        <div className="p-4 text-xs text-[var(--ui-muted)]">표시할 Diff 내용이 없습니다.</div>
      ) : (
        <>
          {displayedLines.map((line, idx) => {
            const entry = find?.lineEntries[idx];
            const activeLocal =
              find &&
              entry &&
              find.activeIndex >= entry.offset &&
              find.activeIndex < entry.offset + entry.ranges.length
                ? find.activeIndex - entry.offset
                : -1;
            return (
              <div key={idx} className={`whitespace-pre px-3.5 py-0.5 ${diffLineClass(line)}`}>
                {find && line
                  ? renderHighlightedText(line, find.query, {
                      caseSensitive: find.caseSensitive,
                      activeLocalIndex: activeLocal,
                      setActiveRef: find.setActiveRef,
                    })
                  : line || ' '}
              </div>
            );
          })}
          {remaining > 0 ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-2 font-sans text-xs text-[var(--ui-muted)]">
              <span className="font-mono-code tabular">
                {displayedLines.length.toLocaleString()} / {lines.length.toLocaleString()}줄 표시 중
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setVisibleCount((n) => Math.min(lines.length, n + LOAD_MORE_LINES_STEP))
                  }
                >
                  {Math.min(LOAD_MORE_LINES_STEP, remaining).toLocaleString()}줄 더 보기
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setVisibleCount(lines.length)}
                >
                  전체 보기
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
