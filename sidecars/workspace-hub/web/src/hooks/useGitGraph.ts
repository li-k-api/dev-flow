import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { GitGraphCommit, GitGraphFilter, GitGraphResponse } from '@/types';

export const GIT_GRAPH_PAGE_SIZE = 30;

type Notify = (msg: string, isError?: boolean) => void;
type Scope = 'all' | 'head';

/**
 * The Graph tab: the commit graph of the active repo, plus an optional filter
 * (one issue's commits, or one release's commits). See useFileTree for the refresh rule.
 */
export function useGitGraph(showToast: Notify) {
  const [graph, setGraph] = useState<GitGraphResponse | null>(null);
  const [scope, setScopeState] = useState<Scope>('all');
  const [limit, setLimitState] = useState(GIT_GRAPH_PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<GitGraphFilter | null>(null);
  const [focusedShaRequest, setFocusedShaRequest] = useState<{ sha: string; seq: number } | null>(
    null,
  );
  const scopeRef = useRef<Scope>(scope);
  const limitRef = useRef(limit);
  const reqIdRef = useRef(0);
  const filterReqIdRef = useRef(0);
  const focusSeqRef = useRef(0);
  const graphRef = useRef<GitGraphResponse | null>(graph);
  graphRef.current = graph;
  // Repo the shown graph belongs to; null means it must be (re)loaded when the tab opens.
  const loadedForRef = useRef<string | null>(null);

  const setLimit = useCallback((next: number) => {
    limitRef.current = next;
    setLimitState(next);
  }, []);

  const refresh = useCallback(
    async (
      targetRepo: string | null,
      options?: { scope?: Scope; limit?: number; silent?: boolean },
    ) => {
      if (!targetRepo) return;
      const reqId = ++reqIdRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams({
          repoPath: targetRepo,
          scope: options?.scope ?? scopeRef.current,
          limit: String(options?.limit ?? limitRef.current),
        });
        const data = await apiFetch<GitGraphResponse>(`/api/git/graph?${qs.toString()}`);
        if (reqId !== reqIdRef.current) return;
        setGraph(data);
        loadedForRef.current = targetRepo;
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent) {
          showToast(
            `Git 그래프 조회 실패: ${err instanceof Error ? err.message : String(err)}`,
            true,
          );
        }
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [showToast],
  );

  /** Commits or refs may have changed. */
  const invalidate = useCallback(
    (targetRepo: string | null) => {
      if (targetRepo) void refresh(targetRepo, { silent: true });
      else loadedForRef.current = null;
    },
    [refresh],
  );

  /** The tab was opened: load the graph if it isn't this repo's, or is out of date. */
  const activate = useCallback(
    (targetRepo: string | null, isGitRepo: boolean) => {
      if (targetRepo && isGitRepo && loadedForRef.current !== targetRepo) void refresh(targetRepo);
    },
    [refresh],
  );

  const changeScope = useCallback(
    (targetRepo: string | null, nextScope: Scope) => {
      scopeRef.current = nextScope;
      setScopeState(nextScope);
      setLimit(GIT_GRAPH_PAGE_SIZE);
      void refresh(targetRepo, { scope: nextScope, limit: GIT_GRAPH_PAGE_SIZE });
    },
    [refresh, setLimit],
  );

  const loadMore = useCallback(
    (targetRepo: string | null) => {
      const nextLimit = limitRef.current + GIT_GRAPH_PAGE_SIZE;
      setLimit(nextLimit);
      void refresh(targetRepo, { limit: nextLimit });
    },
    [refresh, setLimit],
  );

  /** Drop the shown graph (it will load again when the tab opens). */
  const clearData = useCallback(() => {
    setGraph(null);
    loadedForRef.current = null;
  }, []);

  /** Another repo was selected: drop the graph, the filter and paging. */
  const clear = useCallback(() => {
    reqIdRef.current += 1;
    filterReqIdRef.current += 1;
    loadedForRef.current = null;
    setGraph(null);
    setFilter(null);
    setFocusedShaRequest(null);
    setLimit(GIT_GRAPH_PAGE_SIZE);
  }, [setLimit]);

  const markNotGitRepo = useCallback(() => {
    setGraph({ available: false, reason: 'not_git_repo', commits: [], hasMore: false });
    loadedForRef.current = null;
  }, []);

  const showIssueCommits = useCallback(
    (
      issueNumber: number,
      issueTitle: string | undefined,
      commits: GitGraphCommit[],
      focusSha?: string,
    ) => {
      filterReqIdRef.current += 1;
      setFilter({ kind: 'issue', issueNumber, issueTitle, commits, focusSha });
    },
    [],
  );

  /** Show the commits of one release (or the unreleased ones), loading them from the server. */
  const showTagCommits = useCallback(
    async (
      targetRepo: string,
      tagName: string,
      prevTag: string | null,
      isUnreleased: boolean,
      isStillTarget: () => boolean,
    ) => {
      const reqId = ++filterReqIdRef.current;
      setFilter({ kind: 'tag', tagName, prevTag, isUnreleased, commits: [], loading: true });
      try {
        const qs = new URLSearchParams({ repoPath: targetRepo, limit: '200' });
        if (isUnreleased) {
          if (prevTag) qs.set('fromTag', prevTag);
          else qs.set('scope', 'head');
        } else {
          qs.set('tag', tagName);
          if (prevTag) qs.set('prevTag', prevTag);
        }
        const data = await apiFetch<GitGraphResponse>(`/api/git/graph?${qs.toString()}`);
        if (reqId !== filterReqIdRef.current || !isStillTarget()) return;
        setFilter({
          kind: 'tag',
          tagName,
          prevTag,
          isUnreleased,
          commits: data.commits || [],
          loading: false,
        });
      } catch (err) {
        if (reqId !== filterReqIdRef.current) return;
        showToast(`태그 커밋 조회 실패: ${err instanceof Error ? err.message : String(err)}`, true);
        setFilter((prev) => (prev?.kind === 'tag' ? { ...prev, loading: false } : prev));
      }
    },
    [showToast],
  );

  /** Show the commits reachable from a single branch, loading them from the server. */
  const showBranchCommits = useCallback(
    async (
      targetRepo: string,
      branchName: string,
      issueNumber: number | undefined,
      isStillTarget: () => boolean,
    ) => {
      const reqId = ++filterReqIdRef.current;
      setFilter({ kind: 'branch', branchName, issueNumber, commits: [], loading: true });
      try {
        const qs = new URLSearchParams({
          repoPath: targetRepo,
          branch: branchName,
          limit: '100',
        });
        const data = await apiFetch<GitGraphResponse>(`/api/git/graph?${qs.toString()}`);
        if (reqId !== filterReqIdRef.current || !isStillTarget()) return;
        setFilter({
          kind: 'branch',
          branchName,
          issueNumber,
          commits: data.commits || [],
          loading: false,
        });
      } catch (err) {
        if (reqId !== filterReqIdRef.current) return;
        showToast(
          `브랜치 커밋 조회 실패: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
        setFilter((prev) => (prev?.kind === 'branch' ? { ...prev, loading: false } : prev));
      }
    },
    [showToast],
  );

  /** Jump directly to a specific commit SHA: focus it in the loaded graph, or load it alone. */
  const focusCommit = useCallback(
    async (targetRepo: string, sha: string, isStillTarget: () => boolean) => {
      if (!targetRepo || !sha) return;
      const lowerSha = sha.toLowerCase();
      const loadedCommits =
        loadedForRef.current === targetRepo ? graphRef.current?.commits || [] : [];
      const existing = loadedCommits.find(
        (c) => c.sha.toLowerCase() === lowerSha || c.sha.toLowerCase().startsWith(lowerSha),
      );
      if (existing) {
        filterReqIdRef.current += 1;
        setFilter(null);
        focusSeqRef.current += 1;
        setFocusedShaRequest({ sha: existing.sha, seq: focusSeqRef.current });
        return;
      }

      const reqId = ++filterReqIdRef.current;
      setFilter({ kind: 'commit', sha, commits: [], loading: true });
      try {
        const qs = new URLSearchParams({ repoPath: targetRepo, sha });
        const data = await apiFetch<{ commit: GitGraphCommit | null }>(
          `/api/git/commit?${qs.toString()}`,
        );
        if (reqId !== filterReqIdRef.current || !isStillTarget()) return;
        const commits = data.commit ? [data.commit] : [];
        setFilter({ kind: 'commit', sha: data.commit?.sha || sha, commits, loading: false });
        if (data.commit?.sha) {
          focusSeqRef.current += 1;
          setFocusedShaRequest({ sha: data.commit.sha, seq: focusSeqRef.current });
        }
      } catch (err) {
        if (reqId !== filterReqIdRef.current) return;
        showToast(`커밋 조회 실패: ${err instanceof Error ? err.message : String(err)}`, true);
        setFilter((prev) => (prev?.kind === 'commit' ? { ...prev, loading: false } : prev));
      }
    },
    [showToast],
  );

  /** Back from a filter to the full graph; loads it if it isn't this repo's yet. */
  const clearFilter = useCallback(
    (targetRepo: string | null, isGitRepo: boolean, hasGraph: boolean) => {
      filterReqIdRef.current += 1;
      setFilter(null);
      setFocusedShaRequest(null);
      if (targetRepo && isGitRepo && (!hasGraph || loadedForRef.current !== targetRepo)) {
        void refresh(targetRepo);
      }
    },
    [refresh],
  );

  return {
    graph,
    scope,
    limit,
    loading,
    filter,
    focusedShaRequest,
    setLimit,
    refresh,
    invalidate,
    activate,
    changeScope,
    loadMore,
    clearData,
    clear,
    markNotGitRepo,
    showIssueCommits,
    showTagCommits,
    showBranchCommits,
    focusCommit,
    clearFilter,
  };
}
