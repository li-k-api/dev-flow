import {
  Archive,
  ArrowUpRight,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Search,
  Tag,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SubRepoSelector } from '@/components/SubRepoSelector';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  buildCurvePath,
  computeGraphLanes,
  GRAPH_ROW_HEIGHT,
  getGraphWidth,
  getLaneColor,
  getLaneX,
} from '@/lib/git-graph';
import { apiFetch } from '@/lib/sidecar';
import { useScrollMemory } from '@/lib/use-scroll-memory';
import { formatShortTime } from '@/lib/utils';
import type {
  GitCommitDetail,
  GitGraphCommit,
  GitGraphFilter,
  GitGraphResponse,
  GitRef,
  SubRepoInfo,
} from '@/types';
import {
  extractIssueNumberFromBranch,
  extractIssueNumbersFromText,
  tokenizeIssueReferences,
} from '../../../../../src/issue-links.mjs';

interface GitGraphTabProps {
  repoPath: string | null;
  /** Whether the Graph tab is the one on screen (it stays mounted while hidden). */
  isActive?: boolean;
  subRepos?: SubRepoInfo[];
  selectedSubRepoPath?: string | null;
  onSelectSubRepo?: (repoPath: string) => void;
  graph: GitGraphResponse | null;
  scope: 'all' | 'head';
  loading: boolean;
  graphFilter: GitGraphFilter | null;
  focusedShaRequest?: { sha: string; seq: number } | null;
  canJumpToIssue: boolean;
  stashCount?: number;
  onOpenStashDialog?: () => void;
  onScopeChange: (next: 'all' | 'head') => void;
  onLoadMore: () => void;
  onClearFilter: () => void;
  onJumpToIssue: (issueNumber: number) => void;
}

function formatRelativeOrShortTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60 && diffSec >= 0) return '방금 전';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60 && diffMin >= 0) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24 && diffHour >= 0) return `${diffHour}시간 전`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7 && diffDay >= 0) return `${diffDay}일 전`;
  return formatShortTime(iso);
}

function RefBadge({ gitRef }: { gitRef: GitRef }) {
  if (gitRef.type === 'head' || gitRef.isHead) {
    const label = gitRef.type === 'branch' ? `HEAD → ${gitRef.name}` : gitRef.name;
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_40%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[1px] text-[10.5px] font-medium leading-4 text-[var(--ui-primary)]">
        <GitBranch className="h-2.5 w-2.5" />
        <span className="font-mono-code max-w-[120px] truncate">{label}</span>
      </span>
    );
  }

  if (gitRef.type === 'branch') {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] px-1.5 py-[1px] text-[10.5px] font-medium leading-4 text-[var(--ui-ok)]">
        <GitBranch className="h-2.5 w-2.5" />
        <span className="font-mono-code max-w-[110px] truncate">{gitRef.name}</span>
      </span>
    );
  }

  if (gitRef.type === 'tag') {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-1.5 py-[1px] text-[10.5px] font-medium leading-4 text-[var(--ui-warn)]">
        <Tag className="h-2.5 w-2.5" />
        <span className="font-mono-code max-w-[100px] truncate">{gitRef.name}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[1px] text-[10.5px] leading-4 text-[var(--ui-muted)]">
      <span className="font-mono-code max-w-[110px] truncate">{gitRef.name}</span>
    </span>
  );
}

function SubjectWithIssueLinks({
  subject,
  canJumpToIssue,
  onJumpToIssue,
}: {
  subject: string;
  canJumpToIssue: boolean;
  onJumpToIssue: (issueNumber: number) => void;
}) {
  if (!canJumpToIssue) {
    return <>{subject}</>;
  }
  const tokens = tokenizeIssueReferences(subject);
  if (tokens.length === 0) {
    return <>{subject}</>;
  }
  return (
    <>
      {tokens.map((token, idx) =>
        token.type === 'issue' ? (
          <button
            key={`${token.issueNumber}-${idx}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onJumpToIssue(token.issueNumber);
            }}
            onKeyDown={(e) => e.stopPropagation()}
            className="font-mono-code text-[var(--ui-primary)] hover:underline cursor-pointer"
            title={`이슈 #${token.issueNumber} 보기`}
          >
            {token.raw}
          </button>
        ) : (
          <span key={`t-${idx}`}>{token.value}</span>
        ),
      )}
    </>
  );
}

export function GitGraphTab({
  repoPath,
  isActive = true,
  subRepos = [],
  selectedSubRepoPath = null,
  onSelectSubRepo,
  graph,
  scope,
  loading,
  graphFilter,
  focusedShaRequest = null,
  canJumpToIssue,
  stashCount = 0,
  onOpenStashDialog,
  onScopeChange,
  onLoadMore,
  onClearFilter,
  onJumpToIssue,
}: GitGraphTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedSha, setExpandedSha] = useState<string | null>(null);
  const [detailsBySha, setDetailsBySha] = useState<Record<string, GitCommitDetail>>({});
  const [loadingSha, setLoadingSha] = useState<string | null>(null);
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastFocusSeqRef = useRef<number>(-1);

  useEffect(() => {
    setExpandedSha(null);
    setDetailsBySha({});
    setDetailErrors({});
    setLoadingSha(null);
  }, [repoPath]);

  const loadCommitDetail = useCallback(
    async (sha: string) => {
      if (!repoPath || detailsBySha[sha]) return;
      setLoadingSha(sha);
      setDetailErrors((prev) => {
        const next = { ...prev };
        delete next[sha];
        return next;
      });
      try {
        const qs = new URLSearchParams({
          repoPath,
          sha,
        });
        const res = await apiFetch<{ commit: GitCommitDetail }>(`/api/git/commit?${qs.toString()}`);
        if (res.commit) {
          setDetailsBySha((prev) => ({ ...prev, [sha]: res.commit }));
        }
      } catch (err) {
        setDetailErrors((prev) => ({
          ...prev,
          [sha]: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        setLoadingSha((prev) => (prev === sha ? null : prev));
      }
    },
    [repoPath, detailsBySha],
  );

  useEffect(() => {
    if (graphFilter?.kind === 'issue' && graphFilter.focusSha) {
      setExpandedSha(graphFilter.focusSha);
      void loadCommitDetail(graphFilter.focusSha);
    } else if (graphFilter?.kind === 'commit' && graphFilter.commits.length > 0) {
      const targetSha = graphFilter.commits[0].sha;
      setExpandedSha(targetSha);
      void loadCommitDetail(targetSha);
    } else if (graphFilter) {
      setExpandedSha(null);
    }
  }, [graphFilter, loadCommitDetail]);

  useEffect(() => {
    if (!focusedShaRequest || focusedShaRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusedShaRequest.seq;
    const sha = focusedShaRequest.sha;
    setExpandedSha(sha);
    void loadCommitDetail(sha);
    requestAnimationFrame(() => {
      const el = rowRefs.current.get(sha);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }, [focusedShaRequest, loadCommitDetail]);

  const commits = graphFilter ? graphFilter.commits : graph?.commits || [];
  // Each view (whole graph, an issue's commits, a tag's commits, a branch's commits) keeps its own position,
  // so clearing a filter goes back to where the full graph was.
  const filterKey = !graphFilter
    ? 'all'
    : graphFilter.kind === 'issue'
      ? `issue:${graphFilter.issueNumber}`
      : graphFilter.kind === 'branch'
        ? `branch:${graphFilter.branchName}`
        : graphFilter.kind === 'commit'
          ? `commit:${graphFilter.sha}`
          : `tag:${graphFilter.isUnreleased ? '' : graphFilter.tagName}`;
  const graphScroll = useScrollMemory(`graph:${repoPath ?? ''}:${scope}:${filterKey}`, isActive);
  const filteredCommits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter((c) => {
      if (c.subject.toLowerCase().includes(q)) return true;
      if (c.sha.toLowerCase().includes(q) || c.shortSha.toLowerCase().includes(q)) return true;
      if (c.authorName.toLowerCase().includes(q) || c.authorEmail.toLowerCase().includes(q)) {
        return true;
      }
      return (c.refs || []).some((r) => r.name.toLowerCase().includes(q));
    });
  }, [commits, searchQuery]);

  const layout = useMemo(() => computeGraphLanes(filteredCommits), [filteredCommits]);
  const graphWidth = getGraphWidth(layout.maxLanes);

  const handleToggleCommit = async (commit: GitGraphCommit) => {
    if (expandedSha === commit.sha) {
      setExpandedSha(null);
      return;
    }
    setExpandedSha(commit.sha);
    await loadCommitDetail(commit.sha);
  };

  const renderSubRepoBar = () =>
    subRepos.length > 0 ? (
      <SubRepoSelector
        subRepos={subRepos}
        selectedRepoPath={selectedSubRepoPath}
        onSelect={onSelectSubRepo}
      />
    ) : null;

  if (!repoPath) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {renderSubRepoBar()}
        <div className="p-4">
          <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            워크스페이스를 열면 Git 브랜치와 커밋 그래프를 표시합니다.
          </div>
        </div>
      </div>
    );
  }

  if (!graphFilter && graph && !graph.available) {
    const msg =
      graph.reason === 'not_git_repo'
        ? '현재 열린 폴더가 Git 저장소가 아니어서 커밋 그래프를 표시할 수 없습니다.'
        : 'Git 커밋 그래프를 불러올 수 없습니다.';
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {renderSubRepoBar()}
        <div className="p-4">
          <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            {msg}
          </div>
        </div>
      </div>
    );
  }

  const dirtyCount = graph?.dirtyCount ?? 0;
  const centerY = GRAPH_ROW_HEIGHT / 2;
  const isFilterLoading = Boolean(
    (graphFilter?.kind === 'tag' ||
      graphFilter?.kind === 'branch' ||
      graphFilter?.kind === 'commit') &&
      graphFilter.loading,
  );

  return (
    <div
      ref={graphScroll.ref}
      onScroll={graphScroll.onScroll}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="flex flex-col">
        {renderSubRepoBar()}
        {/* Top Toolbar */}
        <div className="space-y-2 border-b border-[var(--ui-border)] px-3.5 py-2.5">
          {graphFilter ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-2.5 py-1.5 text-xs">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {graphFilter.kind === 'issue' ? (
                  <>
                    <span className="font-mono-code shrink-0 font-semibold text-[var(--ui-primary)]">
                      #{graphFilter.issueNumber}
                    </span>
                    {graphFilter.issueTitle ? (
                      <span className="truncate font-medium text-[var(--ui-fg)]">
                        {graphFilter.issueTitle}
                      </span>
                    ) : null}
                    <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                      · 커밋 {graphFilter.commits.length}개
                    </span>
                  </>
                ) : graphFilter.kind === 'branch' ? (
                  <>
                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--ui-primary)]" />
                    <span className="font-mono-code truncate font-semibold text-[var(--ui-fg)]">
                      {graphFilter.branchName}
                    </span>
                    {isFilterLoading ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ui-muted)]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        불러오는 중…
                      </span>
                    ) : (
                      <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                        · 커밋 {graphFilter.commits.length}개
                      </span>
                    )}
                  </>
                ) : graphFilter.kind === 'commit' ? (
                  <>
                    <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--ui-primary)]" />
                    <span className="font-mono-code shrink-0 font-semibold text-[var(--ui-primary)]">
                      {graphFilter.sha.slice(0, 7)}
                    </span>
                    {isFilterLoading ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ui-muted)]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        불러오는 중…
                      </span>
                    ) : graphFilter.commits[0] ? (
                      <span className="truncate font-medium text-[var(--ui-fg)]">
                        {graphFilter.commits[0].subject}
                      </span>
                    ) : (
                      <span className="truncate text-[var(--ui-muted)]">커밋</span>
                    )}
                  </>
                ) : (
                  <>
                    <Tag className="h-3.5 w-3.5 shrink-0 text-[var(--ui-warn)]" />
                    <span className="font-mono-code truncate font-semibold text-[var(--ui-fg)]">
                      {graphFilter.isUnreleased ? '미배포' : graphFilter.tagName}
                    </span>
                    {isFilterLoading ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ui-muted)]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        불러오는 중…
                      </span>
                    ) : (
                      <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                        · 커밋 {graphFilter.commits.length}개
                      </span>
                    )}
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {(graphFilter.kind === 'issue' || graphFilter.kind === 'branch') &&
                graphFilter.issueNumber !== undefined &&
                canJumpToIssue ? (
                  <button
                    type="button"
                    onClick={() => onJumpToIssue(graphFilter.issueNumber!)}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--ui-primary)] hover:bg-[var(--ui-card)] cursor-pointer"
                  >
                    이슈 보기
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onClearFilter}
                  aria-label="필터 해제"
                  title="필터 해제"
                  className="rounded p-0.5 text-[var(--ui-muted)] hover:bg-[var(--ui-card)] hover:text-[var(--ui-fg)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="브랜치 범위"
                className="inline-flex rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5 text-xs"
              >
                {(
                  [
                    { key: 'all', label: '전체 브랜치' },
                    { key: 'head', label: '현재 브랜치' },
                  ] as const
                ).map((opt) => {
                  const selected = scope === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onScopeChange(opt.key)}
                      className={`rounded px-2.5 py-1 transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5">
                {dirtyCount > 0 ? (
                  <span className="tabular inline-flex items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--ui-warn)]">
                    미커밋 변경 {dirtyCount}개
                  </span>
                ) : null}
                {onOpenStashDialog ? (
                  <Button
                    type="button"
                    variant={stashCount > 0 ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={onOpenStashDialog}
                    title="Git 스태시(Stash) 목록 관리"
                    className="h-6 px-2 text-[11px]"
                  >
                    <Archive className="h-3 w-3" />
                    스태시
                    {stashCount > 0 ? (
                      <span className="font-mono-code tabular text-[10.5px] text-[var(--ui-primary)]">
                        {stashCount}
                      </span>
                    ) : null}
                  </Button>
                ) : null}
              </div>
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ui-muted)]" />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="커밋 메시지, 브랜치, 작성자, SHA 검색…"
              aria-label="커밋 검색"
              className="pl-8"
            />
          </div>
        </div>

        {/* Commit List */}
        {isFilterLoading || (!graphFilter && !graph && loading) ? (
          <div className="p-5 text-center text-xs text-[var(--ui-muted)]">
            커밋 그래프를 불러오는 중…
          </div>
        ) : filteredCommits.length === 0 ? (
          <div className="p-4">
            <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
              {commits.length === 0
                ? graphFilter
                  ? '해당 조건과 연결된 커밋이 없습니다.'
                  : '아직 기록된 커밋이 없습니다.'
                : '검색 조건과 일치하는 커밋이 없습니다.'}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--ui-border)]">
            {layout.rows.map((row) => {
              const { commit } = row;
              const isExpanded = expandedSha === commit.sha;
              const detail = detailsBySha[commit.sha];
              const isLoadingDetail = loadingSha === commit.sha;
              const detailError = detailErrors[commit.sha];
              const nodeX = getLaneX(row.col);
              const nodeColor = getLaneColor(row.colorIndex);

              const linkedIssueSet = new Set<number>();
              for (const n of extractIssueNumbersFromText(
                detail?.body ? `${commit.subject}\n${detail.body}` : commit.subject,
              )) {
                linkedIssueSet.add(n);
              }
              for (const ref of commit.refs || []) {
                if (ref.type === 'branch' || ref.type === 'remote') {
                  const n = extractIssueNumberFromBranch(ref.name);
                  if (n !== null) linkedIssueSet.add(n);
                }
              }
              const linkedIssueNums = [...linkedIssueSet];

              return (
                <div
                  key={commit.sha}
                  ref={(el) => {
                    if (el) rowRefs.current.set(commit.sha, el);
                    else rowRefs.current.delete(commit.sha);
                  }}
                  className={isExpanded ? 'bg-[var(--ui-subtle)]' : undefined}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isExpanded}
                    onClick={() => void handleToggleCommit(commit)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void handleToggleCommit(commit);
                      }
                    }}
                    className="flex h-[48px] w-full items-stretch text-left transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
                  >
                    {/* SVG Graph Column */}
                    <svg
                      width={graphWidth}
                      height={GRAPH_ROW_HEIGHT}
                      className="shrink-0"
                      aria-hidden="true"
                    >
                      {row.passThroughLanes.map((lane) => {
                        const x = getLaneX(lane.col);
                        return (
                          <line
                            key={`pt-${lane.col}`}
                            x1={x}
                            y1={0}
                            x2={x}
                            y2={GRAPH_ROW_HEIGHT}
                            stroke={getLaneColor(lane.colorIndex)}
                            strokeWidth={1.75}
                          />
                        );
                      })}

                      {row.incomingEdges.map((edge, idx) => (
                        <path
                          key={`in-${idx}`}
                          d={buildCurvePath(
                            getLaneX(edge.fromCol),
                            0,
                            getLaneX(edge.toCol),
                            centerY,
                          )}
                          fill="none"
                          stroke={getLaneColor(edge.colorIndex)}
                          strokeWidth={1.75}
                        />
                      ))}

                      {row.outgoingEdges.map((edge, idx) => (
                        <path
                          key={`out-${idx}`}
                          d={buildCurvePath(
                            getLaneX(edge.fromCol),
                            centerY,
                            getLaneX(edge.toCol),
                            GRAPH_ROW_HEIGHT,
                          )}
                          fill="none"
                          stroke={getLaneColor(edge.colorIndex)}
                          strokeWidth={1.75}
                        />
                      ))}

                      {row.isHead ? (
                        <circle
                          cx={nodeX}
                          cy={centerY}
                          r={5.5}
                          fill="var(--ui-bg)"
                          stroke={nodeColor}
                          strokeWidth={1.75}
                        />
                      ) : null}

                      <circle
                        cx={nodeX}
                        cy={centerY}
                        r={row.isHead ? 3 : row.isMerge ? 3.75 : 3.5}
                        fill={row.isMerge && !row.isHead ? 'var(--ui-bg)' : nodeColor}
                        stroke={row.isMerge && !row.isHead ? nodeColor : 'var(--ui-bg)'}
                        strokeWidth={row.isMerge && !row.isHead ? 2 : 1.25}
                      />
                    </svg>

                    {/* Commit Info Column */}
                    <div className="flex min-w-0 flex-1 flex-col justify-center pr-3.5 py-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {(commit.refs || []).slice(0, 3).map((ref, idx) => (
                          <RefBadge key={`${ref.type}-${ref.name}-${idx}`} gitRef={ref} />
                        ))}
                        {(commit.refs || []).length > 3 ? (
                          <span className="shrink-0 text-[10.5px] text-[var(--ui-muted)]">
                            +{commit.refs.length - 3}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-[var(--ui-fg)]">
                          <SubjectWithIssueLinks
                            subject={commit.subject}
                            canJumpToIssue={canJumpToIssue}
                            onJumpToIssue={onJumpToIssue}
                          />
                        </span>
                      </div>

                      <div className="flex items-center gap-2 text-[12px] text-[var(--ui-muted)]">
                        <span className="font-mono-code inline-flex shrink-0 items-center gap-0.5">
                          <GitCommitHorizontal className="h-3 w-3" />
                          {commit.shortSha}
                        </span>
                        <span className="min-w-0 truncate">{commit.authorName}</span>
                        <span className="tabular ml-auto shrink-0">
                          {formatRelativeOrShortTime(commit.authoredAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Inline Detail Drawer with Continuous Vertical Lanes */}
                  {isExpanded ? (
                    <div className="flex items-stretch">
                      <svg width={graphWidth} className="shrink-0 self-stretch" aria-hidden="true">
                        {row.continuingLanes.map((lane) => {
                          const x = getLaneX(lane.col);
                          return (
                            <line
                              key={`cont-${lane.col}`}
                              x1={x}
                              y1={0}
                              x2={x}
                              y2="100%"
                              stroke={getLaneColor(lane.colorIndex)}
                              strokeWidth={1.75}
                            />
                          );
                        })}
                      </svg>

                      <div className="min-w-0 flex-1 space-y-2.5 border-t border-[var(--ui-border)] py-3 pr-3.5 text-[13px]">
                        <div className="space-y-1">
                          <div className="font-medium text-[var(--ui-fg)] leading-snug break-keep">
                            <SubjectWithIssueLinks
                              subject={commit.subject}
                              canJumpToIssue={canJumpToIssue}
                              onJumpToIssue={onJumpToIssue}
                            />
                          </div>
                          {(commit.refs || []).length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              {commit.refs.map((ref, idx) => (
                                <RefBadge
                                  key={`detail-${ref.type}-${ref.name}-${idx}`}
                                  gitRef={ref}
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px] text-[var(--ui-muted)]">
                          <span>작성자</span>
                          <span className="truncate text-[var(--ui-soft)]">
                            {commit.authorName}
                            {commit.authorEmail ? ` <${commit.authorEmail}>` : ''}
                          </span>
                          <span>시각</span>
                          <span className="tabular text-[var(--ui-soft)]">
                            {formatShortTime(commit.authoredAt)}
                          </span>
                          <span>SHA</span>
                          <span className="font-mono-code truncate text-[var(--ui-soft)]">
                            {commit.sha}
                          </span>
                          {(commit.parents || []).length > 0 ? (
                            <>
                              <span>부모</span>
                              <span className="flex flex-wrap gap-1">
                                {commit.parents.map((p) => (
                                  <span
                                    key={p}
                                    className="font-mono-code rounded border border-[var(--ui-border)] bg-[var(--ui-card)] px-1.5 py-[1px] text-[10.5px] text-[var(--ui-soft)]"
                                  >
                                    {p.slice(0, 7)}
                                  </span>
                                ))}
                              </span>
                            </>
                          ) : null}
                          {canJumpToIssue && linkedIssueNums.length > 0 ? (
                            <>
                              <span>관련 이슈</span>
                              <span className="flex flex-wrap gap-1">
                                {linkedIssueNums.map((num) => (
                                  <button
                                    key={num}
                                    type="button"
                                    onClick={() => onJumpToIssue(num)}
                                    className="font-mono-code inline-flex items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
                                  >
                                    #{num}
                                  </button>
                                ))}
                              </span>
                            </>
                          ) : null}
                        </div>

                        {isLoadingDetail ? (
                          <div className="text-[11.5px] text-[var(--ui-muted)]">
                            커밋 상세 정보를 불러오는 중…
                          </div>
                        ) : detailError ? (
                          <div className="text-[11.5px] text-[var(--ui-bad)]">
                            상세 조회 실패: {detailError}
                          </div>
                        ) : detail ? (
                          <>
                            {detail.body?.trim() ? (
                              <pre className="whitespace-pre-wrap break-words rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)] p-2.5 font-sans text-[11.5px] leading-relaxed text-[var(--ui-soft)]">
                                {detail.body.trim()}
                              </pre>
                            ) : null}

                            <div className="space-y-1">
                              <div className="text-[11px] font-medium text-[var(--ui-muted)]">
                                변경 파일 ({detail.files?.length ?? 0})
                              </div>
                              {detail.files && detail.files.length > 0 ? (
                                <ul className="divide-y divide-[var(--ui-border)] rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)]">
                                  {detail.files.map((file) => (
                                    <li
                                      key={file.path}
                                      className="flex items-center justify-between gap-2 px-2 py-1 text-[11px]"
                                    >
                                      <span className="font-mono-code inline-flex min-w-0 flex-1 items-center gap-1.5 text-[var(--ui-fg)]">
                                        <FileCode2 className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
                                        <span className="truncate" title={file.path}>
                                          {file.path}
                                        </span>
                                      </span>
                                      <span className="font-mono-code tabular shrink-0 flex items-center gap-1.5">
                                        {file.additions === null && file.deletions === null ? (
                                          <span className="text-[var(--ui-muted)]">binary</span>
                                        ) : (
                                          <>
                                            <span className="text-[var(--ui-ok)]">
                                              +{file.additions ?? 0}
                                            </span>
                                            <span className="text-[var(--ui-bad)]">
                                              -{file.deletions ?? 0}
                                            </span>
                                          </>
                                        )}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <div className="text-[11.5px] text-[var(--ui-muted)]">
                                  변경된 파일 없음
                                </div>
                              )}
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {!graphFilter && graph?.hasMore ? (
              <div className="p-3 text-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loading}
                  onClick={onLoadMore}
                >
                  {loading ? '불러오는 중…' : '더 불러오기'}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
