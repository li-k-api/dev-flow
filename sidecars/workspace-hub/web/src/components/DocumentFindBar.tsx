import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface MatchRange {
  start: number;
  end: number;
}

export function findMatchRanges(text: string, query: string, caseSensitive = false): MatchRange[] {
  if (!text || !query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const hay = caseSensitive ? text : text.toLowerCase();
  const ranges: MatchRange[] = [];
  let cursor = 0;
  let idx = hay.indexOf(needle, cursor);
  while (idx !== -1) {
    ranges.push({ start: idx, end: idx + query.length });
    cursor = idx + query.length;
    idx = hay.indexOf(needle, cursor);
  }
  return ranges;
}

export function renderHighlightedText(
  text: string,
  query: string,
  options?: {
    caseSensitive?: boolean;
    activeLocalIndex?: number;
    setActiveRef?: (el: HTMLElement | null) => void;
  },
): ReactNode {
  if (!query) return text;
  const ranges = findMatchRanges(text, query, Boolean(options?.caseSensitive));
  if (ranges.length === 0) return text;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((r, idx) => {
    if (r.start > cursor) {
      nodes.push(text.slice(cursor, r.start));
    }
    const isActive = options?.activeLocalIndex === idx;
    nodes.push(
      <mark
        key={`${r.start}-${r.end}-${idx}`}
        ref={isActive ? options?.setActiveRef : undefined}
        className={`devflow-find-match ${isActive ? 'devflow-find-match-active' : ''}`}
      >
        {text.slice(r.start, r.end)}
      </mark>,
    );
    cursor = r.end;
  });
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

interface DocumentFindBarProps {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  totalMatches: number;
  focusSignal: number;
  onQueryChange: (q: string) => void;
  onToggleCaseSensitive: () => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export function DocumentFindBar({
  open,
  query,
  caseSensitive,
  activeIndex,
  totalMatches,
  focusSignal,
  onQueryChange,
  onToggleCaseSensitive,
  onNext,
  onPrev,
  onClose,
}: DocumentFindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    });
  }, [open, focusSignal]);

  if (!open) return null;

  const hasQuery = query.length > 0;
  const noMatches = hasQuery && totalMatches === 0;
  const displayIndex = totalMatches > 0 ? activeIndex + 1 : 0;

  return (
    <div
      role="search"
      aria-label="문서 내 검색"
      className="flex shrink-0 items-center gap-1.5 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5"
    >
      <div className="relative min-w-[120px] flex-1">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ui-muted)]" />
        <Input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="문서 내 검색… (Enter: 다음, Shift+Enter: 이전)"
          aria-label="문서 내 검색어"
          className="h-7 pl-7 pr-2 text-xs"
        />
      </div>

      {hasQuery ? (
        <span
          className={`font-mono-code tabular shrink-0 px-1 text-[11px] ${
            noMatches ? 'text-[var(--ui-bad)] font-medium' : 'text-[var(--ui-muted)]'
          }`}
        >
          {displayIndex} / {totalMatches}
        </span>
      ) : null}

      <Button
        type="button"
        variant={caseSensitive ? 'default' : 'ghost'}
        size="icon"
        aria-pressed={caseSensitive}
        title="대소문자 구분 (Aa)"
        aria-label="대소문자 구분"
        onClick={onToggleCaseSensitive}
        className="h-7 w-7 font-mono-code text-[11px] font-semibold"
      >
        Aa
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={totalMatches === 0}
        title="이전 결과 (Shift+Enter)"
        aria-label="이전 결과"
        onClick={onPrev}
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={totalMatches === 0}
        title="다음 결과 (Enter)"
        aria-label="다음 결과"
        onClick={onNext}
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        title="검색 닫기 (Esc)"
        aria-label="검색 닫기"
        onClick={onClose}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
