import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { GitHubIssue, GitHubLabel, IssueGitLinksResponse, IssueViewMode } from '@/types';

const ISSUES_FETCH_LIMIT = 100;
/** GitHub is slow and rate limited: on focus, refresh at most this often. */
const FOCUS_THROTTLE_MS = 15_000;
/** An issue detail younger than this is shown from the cache without asking GitHub again. */
const DETAIL_FRESH_MS = 60_000;

type Notify = (msg: string, isError?: boolean) => void;
type FetchOptions = { force?: boolean; silent?: boolean };

function getIssuesSignature(list: GitHubIssue[]): string {
  return list
    .map((issue) => {
      const labels = (issue.labels || []).map((l) => l.name).join(',');
      return `${issue.number}:${issue.state}:${issue.title}:${issue.updatedAt || ''}:${labels}`;
    })
    .join('|');
}

/**
 * The Issue tab: the repo's GitHub issues, which issues local commits and tags mention
 * ("git links"), and the issue open in the detail view. See useFileTree for the refresh rule.
 */
export function useIssues(showToast: Notify) {
  const [issues, setIssues] = useState<GitHubIssue[]>([]);
  const [labels, setLabels] = useState<GitHubLabel[]>([]);
  const [labelsLoading, setLabelsLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [available, setAvailable] = useState(true);
  const [reason, setReason] = useState('');
  const [view, setView] = useState<IssueViewMode>('releases');
  const [search, setSearchState] = useState('');
  const [gitLinks, setGitLinks] = useState<IssueGitLinksResponse | null>(null);
  const [selectedDetail, setSelectedDetailState] = useState<GitHubIssue | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const issuesRef = useRef<GitHubIssue[]>(issues);
  issuesRef.current = issues;
  const searchRef = useRef(search);
  const gitLinksRef = useRef(gitLinks);
  gitLinksRef.current = gitLinks;
  const selectedDetailRef = useRef<GitHubIssue | null>(selectedDetail);
  const reqIdRef = useRef(0);
  // Repo the shown list belongs to; null means it must be (re)loaded when the tab opens.
  const loadedForRef = useRef<string | null>(null);
  const labelsLoadedForRef = useRef<string | null>(null);
  const labelsReqIdRef = useRef(0);
  const linksReqIdRef = useRef(0);
  const linksStaleRef = useRef(false);
  const detailReqIdRef = useRef(0);
  const detailCacheRef = useRef<Map<string, { issue: GitHubIssue; updatedAt: number }>>(new Map());
  const lastFocusSyncRef = useRef(0);

  const setSelectedDetail = useCallback((issue: GitHubIssue | null) => {
    selectedDetailRef.current = issue;
    setSelectedDetailState(issue);
  }, []);

  const setSearch = useCallback((q: string) => {
    searchRef.current = q;
    setSearchState(q);
  }, []);

  const refreshList = useCallback(
    async (targetRepo: string | null, options?: FetchOptions) => {
      if (!targetRepo) return;
      const reqId = ++reqIdRef.current;
      const silent = Boolean(options?.silent);
      lastFocusSyncRef.current = Date.now();
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams({
          repoPath: targetRepo,
          state: 'all',
          limit: String(ISSUES_FETCH_LIMIT),
        });
        if (options?.force) qs.set('force', '1');
        const data = await apiFetch<{
          available?: boolean;
          reason?: string;
          issues?: GitHubIssue[];
        }>(`/api/issues?${qs.toString()}`);
        if (reqId !== reqIdRef.current) return;
        const nextIssues = data.issues || [];
        setAvailable(data.available !== false);
        setReason(data.reason || '');
        // A silent refresh that changed nothing keeps the same array (no re-render of the list).
        if (
          !silent ||
          loadedForRef.current !== targetRepo ||
          getIssuesSignature(nextIssues) !== getIssuesSignature(issuesRef.current)
        ) {
          setIssues(nextIssues);
        }
        loadedForRef.current = targetRepo;
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent) {
          setAvailable(false);
          setIssues([]);
          showToast(`이슈 조회 실패: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [showToast],
  );

  const ensureLabels = useCallback(
    async (targetRepo: string | null, options?: { force?: boolean }) => {
      if (!targetRepo) return;
      if (!options?.force && labelsLoadedForRef.current === targetRepo) return;
      const reqId = ++labelsReqIdRef.current;
      setLabelsLoading(true);
      try {
        // Reuse the same state/limit key as refreshList so the backend serves cached issues.
        const qs = new URLSearchParams({
          repoPath: targetRepo,
          state: 'all',
          limit: String(ISSUES_FETCH_LIMIT),
          includeLabels: '1',
        });
        const data = await apiFetch<{
          available?: boolean;
          labels?: GitHubLabel[];
        }>(`/api/issues?${qs.toString()}`);
        if (reqId !== labelsReqIdRef.current) return;
        setLabels(Array.isArray(data.labels) ? data.labels : []);
        labelsLoadedForRef.current = targetRepo;
      } catch {
        // Leave labelsLoadedForRef unset so reopening the modal can retry.
      } finally {
        if (reqId === labelsReqIdRef.current) setLabelsLoading(false);
      }
    },
    [],
  );

  const refreshLinks = useCallback(async (targetRepo: string | null, options?: FetchOptions) => {
    if (!targetRepo) return;
    const reqId = ++linksReqIdRef.current;
    try {
      const qs = new URLSearchParams({ repoPath: targetRepo });
      if (options?.force) qs.set('force', '1');
      const data = await apiFetch<IssueGitLinksResponse>(`/api/issues/git-links?${qs.toString()}`);
      if (reqId !== linksReqIdRef.current) return;
      linksStaleRef.current = false;
      setGitLinks(data);
    } catch {
      if (!options?.silent && reqId === linksReqIdRef.current) setGitLinks(null);
    }
  }, []);

  const rememberDetail = useCallback(
    (targetRepo: string, num: number, issue?: GitHubIssue | null) => {
      const key = `${targetRepo}::${num}`;
      if (issue) detailCacheRef.current.set(key, { issue, updatedAt: Date.now() });
      else detailCacheRef.current.delete(key);
    },
    [],
  );

  const closeDetail = useCallback(() => {
    detailReqIdRef.current += 1;
    setDetailLoading(false);
    setSelectedDetail(null);
  }, [setSelectedDetail]);

  /**
   * Show issue `num` in the detail view: from the cache right away when it has it, then
   * from GitHub unless the cached copy is fresh. A silent load only updates an issue that
   * is still open.
   */
  const loadDetail = useCallback(
    async (targetRepo: string, num: number, options?: FetchOptions) => {
      const silent = Boolean(options?.silent);
      const cached = detailCacheRef.current.get(`${targetRepo}::${num}`);
      if (cached && !options?.force) {
        setSelectedDetail(cached.issue);
        if (Date.now() - cached.updatedAt < DETAIL_FRESH_MS) {
          detailReqIdRef.current += 1;
          setDetailLoading(false);
          return;
        }
      } else if (!silent) {
        if (cached) {
          setSelectedDetail(cached.issue);
        } else if (selectedDetailRef.current?.number !== num) {
          setSelectedDetail(issuesRef.current.find((i) => i.number === num) ?? null);
        }
      }
      const reqId = ++detailReqIdRef.current;
      if (!silent) setDetailLoading(true);
      try {
        const qs = new URLSearchParams({ repoPath: targetRepo, number: String(num) });
        if (options?.force) qs.set('force', '1');
        const data = await apiFetch<{ issue: GitHubIssue }>(`/api/issues/detail?${qs.toString()}`);
        if (reqId !== detailReqIdRef.current) return;
        rememberDetail(targetRepo, num, data.issue);
        if (!silent || selectedDetailRef.current?.number === num) setSelectedDetail(data.issue);
      } catch (err) {
        if (reqId !== detailReqIdRef.current) return;
        if (!silent) {
          showToast(
            `이슈 상세 조회 실패: ${err instanceof Error ? err.message : String(err)}`,
            true,
          );
        }
      } finally {
        if (reqId === detailReqIdRef.current) setDetailLoading(false);
      }
    },
    [rememberDetail, setSelectedDetail, showToast],
  );

  const isLoadedFor = useCallback((targetRepo: string | null) => {
    return Boolean(targetRepo && loadedForRef.current === targetRepo);
  }, []);

  /** Load the list (and links) unless this repo's list is already shown. */
  const ensureLoaded = useCallback(
    (targetRepo: string | null) => {
      if (!targetRepo || loadedForRef.current === targetRepo) return false;
      void refreshList(targetRepo);
      void refreshLinks(targetRepo);
      return true;
    },
    [refreshLinks, refreshList],
  );

  /** The tab was opened: load the list if needed, or catch up on stale links. */
  const activate = useCallback(
    (targetRepo: string | null) => {
      if (ensureLoaded(targetRepo)) return;
      if (targetRepo && (linksStaleRef.current || !gitLinksRef.current)) {
        void refreshLinks(targetRepo, { force: true, silent: true });
      }
    },
    [ensureLoaded, refreshLinks],
  );

  /** Commits or tags changed, so which issues they mention may have too. */
  const invalidateLinks = useCallback(
    (targetRepo: string | null) => {
      if (targetRepo) void refreshLinks(targetRepo, { force: true, silent: true });
      else linksStaleRef.current = true;
    },
    [refreshLinks],
  );

  /** Issues changed on GitHub (one of them, or any when `issueNumber` is missing). */
  const invalidateList = useCallback(
    (targetRepo: string, issueNumber?: number | null) => {
      if (issueNumber) detailCacheRef.current.delete(`${targetRepo}::${issueNumber}`);
      else detailCacheRef.current.clear();
      void refreshList(targetRepo, { force: true, silent: true });
      const openDetail = selectedDetailRef.current;
      if (openDetail && (!issueNumber || issueNumber === openDetail.number)) {
        void loadDetail(targetRepo, openDetail.number, { force: true, silent: true });
      }
    },
    [loadDetail, refreshList],
  );

  /** The panel got focus back while this tab is open: catch changes made on GitHub. */
  const syncOnFocus = useCallback(
    (targetRepo: string) => {
      const nowMs = Date.now();
      if (nowMs - lastFocusSyncRef.current < FOCUS_THROTTLE_MS) return;
      lastFocusSyncRef.current = nowMs;
      void refreshList(targetRepo, { force: true, silent: true });
      void refreshLinks(targetRepo, { force: true, silent: true });
      const openDetail = selectedDetailRef.current;
      if (openDetail) void loadDetail(targetRepo, openDetail.number, { force: true, silent: true });
    },
    [loadDetail, refreshLinks, refreshList],
  );

  /** The repo has no issues to show (`not_git_repo` or `no_github_remote`). */
  const markUnavailable = useCallback((why: string) => {
    reqIdRef.current += 1;
    linksReqIdRef.current += 1;
    labelsReqIdRef.current += 1;
    labelsLoadedForRef.current = null;
    setLoading(false);
    setLabelsLoading(false);
    setAvailable(false);
    setReason(why);
    setIssues([]);
    setLabels([]);
    setGitLinks(null);
  }, []);

  const markAvailable = useCallback(() => {
    setAvailable(true);
    setReason('');
  }, []);

  /** Another repo was selected: forget everything about the previous one. */
  const clear = useCallback(() => {
    reqIdRef.current += 1;
    linksReqIdRef.current += 1;
    detailReqIdRef.current += 1;
    labelsReqIdRef.current += 1;
    loadedForRef.current = null;
    labelsLoadedForRef.current = null;
    linksStaleRef.current = false;
    detailCacheRef.current.clear();
    setLoading(false);
    setLabelsLoading(false);
    setDetailLoading(false);
    setIssues([]);
    setLabels([]);
    setGitLinks(null);
    setSelectedDetail(null);
  }, [setSelectedDetail]);

  const forgetDetails = useCallback(() => detailCacheRef.current.clear(), []);

  /** Mark the list for reloading when the tab is next opened. */
  const markStale = useCallback(() => {
    loadedForRef.current = null;
    linksStaleRef.current = true;
  }, []);

  return {
    issues,
    labels,
    labelsLoading,
    loading,
    available,
    reason,
    view,
    search,
    gitLinks,
    selectedDetail,
    detailLoading,
    setView,
    setSearch,
    setSelectedDetail,
    refreshList,
    refreshLinks,
    ensureLabels,
    rememberDetail,
    closeDetail,
    loadDetail,
    isLoadedFor,
    ensureLoaded,
    activate,
    invalidateLinks,
    invalidateList,
    syncOnFocus,
    markUnavailable,
    markAvailable,
    clear,
    forgetDetails,
    markStale,
  };
}
