import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Search,
} from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { findMatchRanges, renderHighlightedText } from '@/components/DocumentFindBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { resolveRelativeAssetPath } from '@/lib/asset-paths';
import { handleMarkdownDiagramToggleClick, hydrateMarkdownDiagrams } from '@/lib/diagram-hydrate';
import { copyAndNotify } from '@/lib/notify';
import { handleMarkdownCodeCopyClick, useScopedSelectAll } from '@/lib/preview-interactions';
import { fetchRawAsDataUrl, getUrlToken, isMcpAppMode } from '@/lib/sidecar';
import type { FileContentResponse } from '@/types';
import {
  collectJsonMatchPaths,
  type JsonMatchResult,
  joinJsonMatchKey,
  parseDelimitedTable,
  parseEnvFile,
  parseJsonc,
  renderMarkdownToSafeHtml,
} from '../../../../../src/preview-parsers.mjs';

interface FilePreviewPaneProps {
  repoPath: string;
  filePath: string;
  fileContent: FileContentResponse;
  rawUrl: string;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenNativeTab?: () => void;
  onOpenDiff?: () => void;
  findQuery?: string;
  findCaseSensitive?: boolean;
  findActiveIndex?: number;
  onFindMatchCountChange?: (total: number) => void;
  focusFilterSignal?: number;
}

const CSV_INITIAL_ROWS = 200;
const CSV_ROWS_STEP = 200;

function JsonTreeNode({
  name,
  value,
  path,
  matchKey,
  matchResult,
  ancestorMatched,
  depth,
  query,
  expandGen,
  expandState,
  onCopyValue,
}: {
  name: string | null;
  value: unknown;
  path: string;
  matchKey: string;
  matchResult: JsonMatchResult | null;
  ancestorMatched: boolean;
  depth: number;
  query: string;
  expandGen: number;
  expandState: 'auto' | 'all' | 'none';
  onCopyValue: (label: string, val: string) => void;
}) {
  const isObj = typeof value === 'object' && value !== null;
  const isArr = Array.isArray(value);
  const entries = isObj
    ? isArr
      ? (value as unknown[]).map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>)
    : [];

  const defaultOpen = expandState === 'all' ? true : expandState === 'none' ? false : depth < 2;
  const [open, setOpen] = useState(defaultOpen);
  const [lastGen, setLastGen] = useState(expandGen);
  if (expandGen !== lastGen) {
    setLastGen(expandGen);
    setOpen(expandState === 'all' ? true : expandState === 'none' ? false : depth < 2);
  }

  if (matchResult && !ancestorMatched && !matchResult.visiblePaths.has(matchKey)) {
    return null;
  }

  const selfSubtreeMatched = Boolean(matchResult?.matchedSubtreePaths.has(matchKey));
  const hasMatchInSubtree = Boolean(
    matchResult && (matchResult.expandPaths.has(matchKey) || selfSubtreeMatched),
  );
  const effectiveOpen = hasMatchInSubtree || open;
  const childAncestorMatched = ancestorMatched || selfSubtreeMatched;

  const renderedEntries = isObj
    ? entries
        .map(([k, v]) => {
          const childPath = isArr ? `${path}[${k}]` : path ? `${path}.${k}` : k;
          const childMatchKey = joinJsonMatchKey(matchKey, k, isArr);
          return { k, v, childPath, childMatchKey };
        })
        .filter(({ childMatchKey }) => {
          if (!matchResult || childAncestorMatched) return true;
          return matchResult.visiblePaths.has(childMatchKey);
        })
    : [];

  const renderPrimitive = (v: unknown) => {
    if (v === null) {
      return (
        <span className="italic text-[var(--ui-muted)]">
          {renderHighlightedText('null', query)}
        </span>
      );
    }
    if (typeof v === 'string') {
      return (
        <span className="text-emerald-600 dark:text-emerald-400">
          "{renderHighlightedText(v, query)}"
        </span>
      );
    }
    if (typeof v === 'number') {
      return (
        <span className="text-sky-600 dark:text-sky-400">
          {renderHighlightedText(String(v), query)}
        </span>
      );
    }
    if (typeof v === 'boolean') {
      return (
        <span className="text-violet-600 dark:text-violet-400">
          {renderHighlightedText(String(v), query)}
        </span>
      );
    }
    return <span>{renderHighlightedText(String(v), query)}</span>;
  };

  if (!isObj) {
    return (
      <div
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        className="group flex items-start justify-between gap-2 rounded px-1.5 py-0.5 font-mono-code text-[12px] hover:bg-[var(--ui-hover)]"
      >
        <div className="min-w-0 break-all">
          {name !== null ? (
            <>
              <span className="text-[var(--ui-fg)]">{renderHighlightedText(name, query)}</span>
              <span className="text-[var(--ui-muted)]">: </span>
            </>
          ) : null}
          {renderPrimitive(value)}
        </div>
        <button
          type="button"
          title="값 복사"
          onClick={() => onCopyValue(path || name || 'value', String(value))}
          className="shrink-0 opacity-70 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity text-[var(--ui-muted)] hover:text-[var(--ui-fg)] cursor-pointer"
        >
          <Copy className="h-3 w-3" />
        </button>
      </div>
    );
  }

  const openBracket = isArr ? '[' : '{';
  const closeBracket = isArr ? ']' : '}';

  return (
    <div>
      <div
        style={{ paddingLeft: `${4 + depth * 14}px` }}
        className="group flex items-center justify-between gap-2 rounded px-1.5 py-0.5 font-mono-code text-[12px] hover:bg-[var(--ui-hover)]"
      >
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left cursor-pointer"
        >
          {effectiveOpen ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
          )}
          {name !== null ? (
            <>
              <span className="font-medium text-[var(--ui-fg)]">
                {renderHighlightedText(name, query)}
              </span>
              <span className="text-[var(--ui-muted)]">: </span>
            </>
          ) : null}
          <span className="text-[var(--ui-muted)]">
            {openBracket}
            {!effectiveOpen ? ` ${entries.length} ${closeBracket}` : ''}
          </span>
        </button>
        <button
          type="button"
          title="JSON 복사"
          onClick={() => onCopyValue(path || 'root', JSON.stringify(value, null, 2))}
          className="shrink-0 opacity-70 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity text-[var(--ui-muted)] hover:text-[var(--ui-fg)] cursor-pointer"
        >
          <Copy className="h-3 w-3" />
        </button>
      </div>
      {effectiveOpen ? (
        <div>
          {renderedEntries.map(({ k, v, childPath, childMatchKey }) => (
            <JsonTreeNode
              key={childMatchKey}
              name={k}
              value={v}
              path={childPath}
              matchKey={childMatchKey}
              matchResult={matchResult}
              ancestorMatched={childAncestorMatched}
              depth={depth + 1}
              query={query}
              expandGen={expandGen}
              expandState={expandState}
              onCopyValue={onCopyValue}
            />
          ))}
          <div
            style={{ paddingLeft: `${20 + depth * 14}px` }}
            className="font-mono-code text-[12px] text-[var(--ui-muted)]"
          >
            {closeBracket}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function JsonPreview({
  content,
  onNotify,
  focusFilterSignal = 0,
}: {
  content: string;
  onNotify: (msg: string, isError?: boolean) => void;
  focusFilterSignal?: number;
}) {
  const [query, setQuery] = useState('');
  const [expandState, setExpandState] = useState<'auto' | 'all' | 'none'>('auto');
  const [expandGen, setExpandGen] = useState(0);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const lastFocusSignalRef = useRef(focusFilterSignal);
  const parsed = useMemo(() => parseJsonc(content), [content]);
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const matchResult = useMemo(
    () => (parsed.ok ? collectJsonMatchPaths(parsed.value, normalizedQuery) : null),
    [parsed.ok, parsed.value, normalizedQuery],
  );
  const handleCopyValue = useCallback(
    async (label: string, val: string) => {
      await copyAndNotify(val, `${label} 값을 복사했습니다.`, onNotify);
    },
    [onNotify],
  );
  useScopedSelectAll(bodyRef, bodyRef, parsed.ok);

  useEffect(() => {
    if (focusFilterSignal > 0 && focusFilterSignal !== lastFocusSignalRef.current) {
      lastFocusSignalRef.current = focusFilterSignal;
      requestAnimationFrame(() => {
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
      });
    }
  }, [focusFilterSignal]);

  if (!parsed.ok) {
    return (
      <div className="p-4">
        <div className="rounded-md border border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] p-3 text-xs text-[var(--ui-bad)]">
          JSON 파싱 오류: {parsed.error}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5">
        <div className="relative min-w-[140px] flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--ui-muted)]" />
          <Input
            ref={filterInputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (query) setQuery('');
                else filterInputRef.current?.blur();
              }
            }}
            placeholder="키 또는 값 필터…"
            className="h-7 pl-7 text-xs"
          />
        </div>
        <div className="flex items-center gap-1">
          {matchResult ? (
            <span className="font-mono-code tabular mr-1 shrink-0 text-[11px] text-[var(--ui-muted)]">
              {matchResult.matchCount.toLocaleString()}건
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setExpandState('all');
              setExpandGen((g) => g + 1);
            }}
          >
            모두 펼치기
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setExpandState('none');
              setExpandGen((g) => g + 1);
            }}
          >
            모두 접기
          </Button>
        </div>
      </div>
      <div
        ref={bodyRef}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-auto p-2.5 focus:outline-none"
      >
        {matchResult && matchResult.visiblePaths.size === 0 ? (
          <div className="p-4 text-center text-xs text-[var(--ui-muted)]">
            일치하는 키 또는 값이 없습니다.
          </div>
        ) : (
          <JsonTreeNode
            name={null}
            value={parsed.value}
            path=""
            matchKey=""
            matchResult={matchResult}
            ancestorMatched={false}
            depth={0}
            query={normalizedQuery}
            expandGen={expandGen}
            expandState={expandState}
            onCopyValue={handleCopyValue}
          />
        )}
      </div>
    </div>
  );
}

function CsvPreview({
  content,
  ext,
  focusFilterSignal = 0,
}: {
  content: string;
  ext: string;
  focusFilterSignal?: number;
}) {
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const lastFocusSignalRef = useRef(focusFilterSignal);
  const delimiter = ext.toLowerCase() === '.tsv' ? '\t' : ',';
  const table = useMemo(() => parseDelimitedTable(content, delimiter), [content, delimiter]);
  const deferredQuery = useDeferredValue(query);
  useScopedSelectAll(bodyRef, bodyRef, table.headers.length > 0);

  useEffect(() => {
    if (focusFilterSignal > 0 && focusFilterSignal !== lastFocusSignalRef.current) {
      lastFocusSignalRef.current = focusFilterSignal;
      requestAnimationFrame(() => {
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
      });
    }
  }, [focusFilterSignal]);

  const filteredAndSorted = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const rows = q
      ? table.rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(q)))
      : [...table.rows];
    if (sortCol !== null) {
      rows.sort((a, b) => {
        const av = a[sortCol] ?? '';
        const bv = b[sortCol] ?? '';
        const an = Number(av);
        const bn = Number(bv);
        let cmp = 0;
        if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
          cmp = an - bn;
        } else {
          cmp = av.localeCompare(bv);
        }
        return sortAsc ? cmp : -cmp;
      });
    }
    return rows;
  }, [table.rows, deferredQuery, sortCol, sortAsc]);

  const [visibleRows, setVisibleRows] = useState(CSV_INITIAL_ROWS);
  const [trackedRows, setTrackedRows] = useState(filteredAndSorted);
  if (filteredAndSorted !== trackedRows) {
    setTrackedRows(filteredAndSorted);
    setVisibleRows(CSV_INITIAL_ROWS);
  }

  if (table.headers.length === 0) {
    return <div className="p-4 text-xs text-[var(--ui-muted)]">표시할 표 데이터가 없습니다.</div>;
  }

  const trimmedQuery = deferredQuery.trim();
  const displayedRows = filteredAndSorted.slice(0, visibleRows);
  const remainingRows = Math.max(0, filteredAndSorted.length - displayedRows.length);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--ui-muted)]" />
          <Input
            ref={filterInputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (query) setQuery('');
                else filterInputRef.current?.blur();
              }
            }}
            placeholder="행 검색…"
            className="h-7 pl-7 text-xs"
          />
        </div>
        <span className="font-mono-code tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
          {remainingRows > 0
            ? `${displayedRows.length.toLocaleString()} / ${filteredAndSorted.length.toLocaleString()}행 · ${table.headers.length}열`
            : `${filteredAndSorted.length.toLocaleString()}행 · ${table.headers.length}열`}
        </span>
      </div>
      <div ref={bodyRef} tabIndex={-1} className="min-h-0 flex-1 overflow-auto focus:outline-none">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-[var(--ui-elevated)]">
            <tr>
              <th className="border-b border-r border-[var(--ui-border)] px-2 py-1.5 text-[11px] font-medium text-[var(--ui-muted)]">
                #
              </th>
              {table.headers.map((header, colIdx) => {
                const isSorted = sortCol === colIdx;
                return (
                  <th
                    key={`${header}-${colIdx}`}
                    className="border-b border-r border-[var(--ui-border)] px-2.5 py-1.5 font-medium text-[var(--ui-fg)]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (sortCol === colIdx) {
                          if (sortAsc) setSortAsc(false);
                          else setSortCol(null);
                        } else {
                          setSortCol(colIdx);
                          setSortAsc(true);
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-[var(--ui-primary)] cursor-pointer"
                    >
                      <span>{header || `col_${colIdx + 1}`}</span>
                      {isSorted ? (
                        sortAsc ? (
                          <ArrowUp className="h-3 w-3 text-[var(--ui-primary)]" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-[var(--ui-primary)]" />
                        )
                      ) : (
                        <ArrowUpDown className="h-3 w-3 opacity-35" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ui-border)]">
            {displayedRows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-[var(--ui-hover)]">
                <td className="font-mono-code tabular border-r border-[var(--ui-border)] px-2 py-1 text-[11px] text-[var(--ui-muted)]">
                  {rIdx + 1}
                </td>
                {row.map((cell, cIdx) => (
                  <td
                    key={cIdx}
                    className="max-w-[260px] truncate border-r border-[var(--ui-border)] px-2.5 py-1 text-[var(--ui-soft)]"
                    title={cell}
                  >
                    {renderHighlightedText(cell, trimmedQuery)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {remainingRows > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-2 text-xs text-[var(--ui-muted)]">
            <span className="font-mono-code tabular">
              {displayedRows.length.toLocaleString()} / {filteredAndSorted.length.toLocaleString()}
              행 표시 중
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setVisibleRows((n) => Math.min(filteredAndSorted.length, n + CSV_ROWS_STEP))
                }
              >
                {Math.min(CSV_ROWS_STEP, remainingRows).toLocaleString()}행 더 보기
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setVisibleRows(filteredAndSorted.length)}
              >
                전체 보기
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function EnvPreview({
  content,
  onNotify,
  findQuery = '',
  findCaseSensitive = false,
  findActiveIndex = 0,
  onFindMatchCountChange,
}: {
  content: string;
  onNotify: (msg: string, isError?: boolean) => void;
  findQuery?: string;
  findCaseSensitive?: boolean;
  findActiveIndex?: number;
  onFindMatchCountChange?: (total: number) => void;
}) {
  const [revealAll, setRevealAll] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());
  const activeMarkRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const entries = useMemo(() => parseEnvFile(content), [content]);
  useScopedSelectAll(bodyRef, bodyRef, entries.length > 0);

  const entryMatches = useMemo(() => {
    let running = 0;
    const rows = entries.map((entry) => {
      const shown = !entry.isSecret || revealAll || revealedKeys.has(`${entry.line}:${entry.key}`);
      const keyRanges = findQuery ? findMatchRanges(entry.key, findQuery, findCaseSensitive) : [];
      const keyOffset = running;
      running += keyRanges.length;

      const valueText = shown ? entry.value || '' : '';
      const valRanges =
        findQuery && shown ? findMatchRanges(valueText, findQuery, findCaseSensitive) : [];
      const valOffset = running;
      running += valRanges.length;

      return { entry, shown, keyRanges, keyOffset, valRanges, valOffset };
    });
    return { rows, total: running };
  }, [entries, revealAll, revealedKeys, findQuery, findCaseSensitive]);

  useEffect(() => {
    onFindMatchCountChange?.(entryMatches.total);
  }, [entryMatches.total, onFindMatchCountChange]);

  const resolvedActiveIdx =
    entryMatches.total > 0
      ? ((findActiveIndex % entryMatches.total) + entryMatches.total) % entryMatches.total
      : -1;

  useEffect(() => {
    if (resolvedActiveIdx < 0 || !activeMarkRef.current) return;
    activeMarkRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [resolvedActiveIdx, findQuery, findCaseSensitive]);

  if (entries.length === 0) {
    return <div className="p-4 text-xs text-[var(--ui-muted)]">파싱된 환경변수가 없습니다.</div>;
  }

  activeMarkRef.current = null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5">
        <span className="text-[11.5px] text-[var(--ui-muted)]">환경변수 {entries.length}개</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRevealAll((prev) => !prev)}
        >
          {revealAll ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {revealAll ? '시크릿 숨기기' : '시크릿 모두 보기'}
        </Button>
      </div>
      <div
        ref={bodyRef}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-auto divide-y divide-[var(--ui-border)] focus:outline-none"
      >
        {entryMatches.rows.map(({ entry, shown, keyRanges, keyOffset, valRanges, valOffset }) => {
          const activeKeyLocal =
            resolvedActiveIdx >= keyOffset && resolvedActiveIdx < keyOffset + keyRanges.length
              ? resolvedActiveIdx - keyOffset
              : -1;
          const activeValLocal =
            resolvedActiveIdx >= valOffset && resolvedActiveIdx < valOffset + valRanges.length
              ? resolvedActiveIdx - valOffset
              : -1;
          return (
            <div
              key={`${entry.line}-${entry.key}`}
              className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs hover:bg-[var(--ui-hover)]"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono-code font-semibold text-[var(--ui-fg)]">
                    {renderHighlightedText(entry.key, findQuery, {
                      caseSensitive: findCaseSensitive,
                      activeLocalIndex: activeKeyLocal,
                      setActiveRef: (el) => {
                        if (el) activeMarkRef.current = el;
                      },
                    })}
                  </span>
                  <span className="font-mono-code text-[10px] text-[var(--ui-muted)]">
                    L{entry.line}
                  </span>
                </div>
                <div className="font-mono-code truncate text-[11.5px] text-[var(--ui-soft)]">
                  {shown
                    ? entry.value
                      ? renderHighlightedText(entry.value, findQuery, {
                          caseSensitive: findCaseSensitive,
                          activeLocalIndex: activeValLocal,
                          setActiveRef: (el) => {
                            if (el) activeMarkRef.current = el;
                          },
                        })
                      : '(빈 값)'
                    : '••••••••••••'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {entry.isSecret ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title={shown ? '값 숨기기' : '값 보기'}
                    onClick={() => {
                      const k = `${entry.line}:${entry.key}`;
                      setRevealedKeys((prev) => {
                        const next = new Set(prev);
                        if (next.has(k)) next.delete(k);
                        else next.add(k);
                        return next;
                      });
                    }}
                  >
                    {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="값 복사"
                  onClick={async () => {
                    await copyAndNotify(entry.value, `${entry.key} 값을 복사했습니다.`, onNotify);
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function unwrapMarkdownMarks(root: HTMLElement | null) {
  if (!root) return;
  const marks = root.querySelectorAll('mark[data-devflow-find="true"]');
  if (marks.length === 0) return;
  const parents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parents.add(parent);
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
  });
  for (const parent of parents) parent.normalize();
}

export function FilePreviewPane({
  repoPath,
  filePath,
  fileContent,
  rawUrl,
  onNotify,
  onOpenNativeTab,
  onOpenDiff,
  findQuery = '',
  findCaseSensitive = false,
  findActiveIndex = 0,
  onFindMatchCountChange,
  focusFilterSignal = 0,
}: FilePreviewPaneProps) {
  const kind = fileContent.previewKind || 'none';
  const token = getUrlToken();
  const mcpMode = isMcpAppMode();
  const markdownScrollRef = useRef<HTMLDivElement | null>(null);
  const markdownArticleRef = useRef<HTMLElement | null>(null);
  const [diagramTheme, setDiagramTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light',
  );
  useScopedSelectAll(markdownScrollRef, markdownArticleRef, kind === 'markdown');

  useEffect(() => {
    if (kind !== 'markdown' || typeof MutationObserver === 'undefined') return;
    const syncTheme = () => {
      const next = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
      setDiagramTheme(next);
    };
    syncTheme();
    const obs = new MutationObserver(syncTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, [kind]);

  const markdownHtml = useMemo(() => {
    if (kind !== 'markdown' || fileContent.content == null) return '';
    return renderMarkdownToSafeHtml(fileContent.content, {
      resolveAssetUrl: (href) => {
        const rel = resolveRelativeAssetPath(filePath, href);
        if (mcpMode) {
          return `devflow-rel://${encodeURIComponent(rel)}`;
        }
        const qs = new URLSearchParams({ repoPath, path: rel });
        if (token) qs.set('token', token);
        return `/api/files/raw?${qs.toString()}`;
      },
    });
  }, [kind, fileContent.content, filePath, repoPath, token, mcpMode]);

  useEffect(() => {
    const article = markdownArticleRef.current;
    if (!mcpMode || kind !== 'markdown' || !article) return;
    let cancelled = false;
    const imgs = Array.from(article.querySelectorAll('img[src^="devflow-rel://"]'));
    for (const img of imgs) {
      const rawAttr = img.getAttribute('src') || '';
      const rel = decodeURIComponent(rawAttr.slice('devflow-rel://'.length));
      if (!rel) continue;
      void fetchRawAsDataUrl(repoPath, rel)
        .then((dataUrl) => {
          if (!cancelled) img.setAttribute('src', dataUrl);
        })
        .catch(() => {
          // Leave broken image alt text if fetch fails
        });
    }
    return () => {
      cancelled = true;
    };
  }, [mcpMode, kind, markdownHtml, repoPath]);

  useEffect(() => {
    const article = markdownArticleRef.current;
    if (kind !== 'markdown' || !article) return;

    unwrapMarkdownMarks(article);

    if (!findQuery) {
      onFindMatchCountChange?.(0);
      return;
    }

    const needle = findCaseSensitive ? findQuery : findQuery.toLowerCase();
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const matchingNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const val = textNode.nodeValue || '';
      const hay = findCaseSensitive ? val : val.toLowerCase();
      if (val && hay.includes(needle)) {
        matchingNodes.push(textNode);
      }
      current = walker.nextNode();
    }

    const marks: HTMLElement[] = [];
    for (const textNode of matchingNodes) {
      const text = textNode.nodeValue || '';
      const hay = findCaseSensitive ? text : text.toLowerCase();
      const frag = document.createDocumentFragment();
      let cursor = 0;
      let idx = hay.indexOf(needle, cursor);
      while (idx !== -1) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.setAttribute('data-devflow-find', 'true');
        mark.className = 'devflow-find-match';
        mark.textContent = text.slice(idx, idx + findQuery.length);
        frag.appendChild(mark);
        marks.push(mark);
        cursor = idx + findQuery.length;
        idx = hay.indexOf(needle, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }

    onFindMatchCountChange?.(marks.length);
    if (marks.length > 0) {
      const resolved = ((findActiveIndex % marks.length) + marks.length) % marks.length;
      const activeMark = marks[resolved];
      activeMark.classList.add('devflow-find-match-active');
      activeMark.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    return () => {
      unwrapMarkdownMarks(article);
    };
  }, [kind, markdownHtml, findQuery, findCaseSensitive, findActiveIndex, onFindMatchCountChange]);

  useEffect(() => {
    const article = markdownArticleRef.current;
    if (kind !== 'markdown' || !article) return;
    let cancelled = false;
    void hydrateMarkdownDiagrams(article, {
      theme: diagramTheme,
      isCancelled: () => cancelled,
    });
    return () => {
      cancelled = true;
    };
  }, [kind, markdownHtml, diagramTheme]);

  useEffect(() => {
    const article = markdownArticleRef.current;
    if (kind !== 'markdown' || !article) return;
    const onClick = (e: MouseEvent) => {
      if (handleMarkdownDiagramToggleClick(e)) return;
      handleMarkdownCodeCopyClick(e, onNotify);
    };
    article.addEventListener('click', onClick);
    return () => article.removeEventListener('click', onClick);
  }, [kind, onNotify]);

  if (kind === 'markdown') {
    return (
      <div
        ref={markdownScrollRef}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-auto p-4 focus:outline-none"
      >
        <article
          ref={markdownArticleRef}
          className="markdown-preview"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML from renderMarkdownToSafeHtml, which escapes the source and allows only safe tags and URLs
          dangerouslySetInnerHTML={{ __html: markdownHtml }}
        />
      </div>
    );
  }

  if (kind === 'json' && fileContent.content != null) {
    return (
      <JsonPreview
        content={fileContent.content}
        onNotify={onNotify}
        focusFilterSignal={focusFilterSignal}
      />
    );
  }

  if (kind === 'csv' && fileContent.content != null) {
    return (
      <CsvPreview
        content={fileContent.content}
        ext={fileContent.ext}
        focusFilterSignal={focusFilterSignal}
      />
    );
  }

  if (kind === 'env' && fileContent.content != null) {
    return (
      <EnvPreview
        content={fileContent.content}
        onNotify={onNotify}
        findQuery={findQuery}
        findCaseSensitive={findCaseSensitive}
        findActiveIndex={findActiveIndex}
        onFindMatchCountChange={onFindMatchCountChange}
      />
    );
  }

  if (kind === 'pdf') {
    if (mcpMode) {
      return (
        <div className="p-4">
          <div className="space-y-3 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            <p>
              MCP App 인라인 프레임에서는 PDF 미리보기가 제한됩니다. Antigravity 네이티브 파일
              탭에서 열거나 경로를 복사해 확인해 주세요.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onOpenNativeTab ? (
                <Button type="button" variant="default" size="sm" onClick={onOpenNativeTab}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  Antigravity 파일 탭에서 열기
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void copyAndNotify(
                    `${repoPath.replace(/\/+$/, '')}/${filePath}`,
                    `경로를 복사했습니다: ${filePath}`,
                    onNotify,
                  )
                }
              >
                <Copy className="h-3.5 w-3.5" />
                경로 복사
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-0 flex-1 bg-white">
        <iframe
          src={rawUrl}
          title={`PDF Preview: ${filePath}`}
          className="h-full w-full border-0 bg-white"
        />
      </div>
    );
  }

  if (kind === 'image') {
    if (!rawUrl) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-[var(--ui-muted)]">
          이미지를 불러오는 중…
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 overflow-auto bg-[var(--ui-subtle)] p-4">
        <div className="rounded-md border border-[var(--ui-border)] bg-[repeating-conic-gradient(var(--ui-hover)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-2">
          <img src={rawUrl} alt={filePath} className="max-h-[70vh] max-w-full object-contain" />
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono-code text-[11px] text-[var(--ui-muted)]">
            {Math.max(1, Math.round(fileContent.size / 1024))} KB
          </span>
          {onOpenDiff && (fileContent.status || fileContent.diff) ? (
            <Button type="button" variant="outline" size="sm" onClick={onOpenDiff}>
              변경 전후 비교
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return null;
}
