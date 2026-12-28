import { GitBranch, Play, SlidersHorizontal, Terminal } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChecksDialog } from '@/components/ChecksDialog';
import { CommandPalette, type PaletteQuickAction } from '@/components/CommandPalette';
import { FileExplorerTab } from '@/components/FileExplorerTab';
import { GitGraphTab } from '@/components/GitGraphTab';
import { HeaderBar } from '@/components/HeaderBar';
import { IssuesTab } from '@/components/IssuesTab';
import { CloseIssueModal, IssueModal } from '@/components/Modals';
import { StashDialog } from '@/components/StashDialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WorkspacePresetDialog } from '@/components/WorkspacePresetDialog';
import { useFileTree } from '@/hooks/useFileTree';
import { GIT_GRAPH_PAGE_SIZE, useGitGraph } from '@/hooks/useGitGraph';
import { useIssues } from '@/hooks/useIssues';
import { useMemos } from '@/hooks/useMemos';
import { useRepoTarget } from '@/hooks/useRepoTarget';
import { useWorkspaceChecks } from '@/hooks/useWorkspaceChecks';
import type { PromptDeliveryMode } from '@/lib/notify';
import {
  apiFetch,
  getUrlRepoPath,
  initHostBridge,
  isMcpAppMode,
  startAgentConversation,
  syncThemeFromHost,
  waitForInitialToolResult,
} from '@/lib/sidecar';
import type {
  ActiveSessionMeta,
  ChangeScope,
  DeleteWorkspaceResponse,
  FileOpenRequest,
  GitGraphCommit,
  GitHubIssue,
  GitInfo,
  GitStashListResponse,
  IssueDraftPrefill,
  MemoFileLink,
  MemoIssueLink,
  MemoNote,
  SyncResponse,
  TabId,
  WorkspacePresetResponse,
  WorkspaceSummary,
  WorkspacesListResponse,
} from '@/types';
import { extractIssueNumberFromBranch } from '../../../../src/issue-links.mjs';
import { formatMemoIssueDraft } from '../../../../src/memo-links.mjs';
import { computeSyncPollDelayMs, SYNC_BASE_INTERVAL_MS } from '../../../../src/sync-schedule.mjs';
import { formatDurationMs } from '../../../../src/workspace-checks-format.mjs';

// The memo editor pulls in CodeMirror; load it only once the memo tab is first opened.
const MemoTab = lazy(() => import('@/components/MemoTab').then((m) => ({ default: m.MemoTab })));

const CHANGE_SCOPE_KEY = 'devflow.files.changeScope';
const HIDE_TESTS_KEY = 'devflow.files.hideTests';
const AI_DELIVERY_KEY = 'devflow.files.aiDelivery';

function readStoredPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredPref(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable in sandboxed frames.
  }
}

function readFallbackChangeScope(): ChangeScope {
  return readStoredPref(CHANGE_SCOPE_KEY) === 'pr' ? 'pr' : 'working';
}

function readFallbackHideTests(): boolean {
  return readStoredPref(HIDE_TESTS_KEY) === '1';
}

function readFallbackAiDeliveryMode(): PromptDeliveryMode {
  const raw = readStoredPref(AI_DELIVERY_KEY);
  if (raw === 'attach' || raw === 'new-chat' || raw === 'chat') return raw;
  return 'chat';
}

/** What may have changed in the repo, and so which tabs' data to refresh. */
interface RepoChange {
  files?: boolean;
  graph?: boolean;
  links?: boolean;
}

export function App() {
  const [activeTab, setActiveTabState] = useState<TabId>('files');
  const activeTabRef = useRef<TabId>(activeTab);
  const [mountedTabs, setMountedTabs] = useState<Record<TabId, boolean>>({
    files: true,
    issues: false,
    'git-graph': false,
    memo: false,
  });

  const [loading, setLoading] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [deletingWorkspacePath, setDeletingWorkspacePath] = useState<string | null>(null);
  const [workspaceLocked, setWorkspaceLockedState] = useState(false);
  // Conversation this panel was opened from (MCP app mode). When known, the panel follows
  // that conversation's folder instead of whichever agent ran most recently.
  const [panelConversationId, setPanelConversationId] = useState<string | null>(null);
  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);

  const [issueModalState, setIssueModalState] = useState<{
    open: boolean;
    issue: GitHubIssue | null;
    draft?: IssueDraftPrefill | null;
  }>({ open: false, issue: null, draft: null });
  const [closeModalState, setCloseModalState] = useState<{
    open: boolean;
    issueNumber: number | null;
  }>({ open: false, issueNumber: null });
  const [stashDialogOpen, setStashDialogOpen] = useState(false);
  const [stashCount, setStashCount] = useState(0);
  const [checksDialogOpen, setChecksDialogOpen] = useState(false);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [workspacePreset, setWorkspacePreset] = useState<WorkspacePresetResponse | null>(null);
  const [branchPresetRev, setBranchPresetRev] = useState(0);
  const [changeScope, setChangeScopeState] = useState<ChangeScope>(readFallbackChangeScope);
  const [hideTests, setHideTestsState] = useState<boolean>(readFallbackHideTests);
  const [aiDeliveryMode, setAiDeliveryModeState] = useState<PromptDeliveryMode>(
    readFallbackAiDeliveryMode,
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [fileOpenRequest, setFileOpenRequest] = useState<FileOpenRequest | null>(null);
  const [memoOpenRequest, setMemoOpenRequest] = useState<{ id: string; seq: number } | null>(null);
  const openFileReqSeqRef = useRef(0);
  const memoOpenReqSeqRef = useRef(0);
  const workspacePresetRef = useRef<WorkspacePresetResponse | null>(null);
  workspacePresetRef.current = workspacePreset;
  const pendingInitialTabRef = useRef<TabId | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const panelConversationIdRef = useRef(panelConversationId);
  const workspaceLockedRef = useRef(workspaceLocked);
  const lastAutoFollowedKeyRef = useRef<string | null>(null);
  // Folder the conversation follow last landed on; if the panel ends up elsewhere without the
  // user choosing it (e.g. a startup race), the follow puts it back.
  const followResolvedRef = useRef<string | null>(null);
  // Latest requested workspace switch; older switches that answer later are ignored.
  const workspaceReqSeqRef = useRef(0);
  const pendingWorkspaceRef = useRef<string | null>(null);
  const applyWorkspaceRef = useRef<(uris: string[]) => Promise<void>>(async () => {});
  const syncRevRef = useRef<{ gitRev: number; issuesRev: number }>({ gitRev: 0, issuesRev: 0 });
  const syncEpochRef = useRef(0);
  const syncInFlightRef = useRef(false);
  const lastToolResultObjRef = useRef<Record<string, unknown> | null>(null);
  const branchTextRef = useRef<HTMLSpanElement | null>(null);

  const showToast = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const target = useRepoTarget();
  const files = useFileTree(showToast);
  const graph = useGitGraph(showToast);
  const issues = useIssues(showToast);
  const memos = useMemos();
  const { repoPath, git, subRepos, activeSubRepo, activeGitTargetPath, effectiveGit } = target;
  const { repoPathRef, activeGitTargetPathRef, effectiveGitRef } = target;
  const checks = useWorkspaceChecks(activeGitTargetPath || repoPath, showToast);

  const setActiveTab = useCallback((next: TabId) => {
    activeTabRef.current = next;
    setActiveTabState(next);
    setMountedTabs((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
  }, []);

  const setWorkspaceLocked = useCallback((locked: boolean) => {
    workspaceLockedRef.current = locked;
    setWorkspaceLockedState(locked);
  }, []);

  /** True when the active git target has GitHub issues to show. */
  const targetHasIssues = useCallback(() => {
    const targetGit = effectiveGitRef.current;
    return Boolean(activeGitTargetPathRef.current && targetGit?.isGitRepo && targetGit?.remoteSlug);
  }, [activeGitTargetPathRef, effectiveGitRef]);

  const stashCountReqSeqRef = useRef(0);
  const refreshStashCount = useCallback(
    async (gitTarget: string | null) => {
      const seq = ++stashCountReqSeqRef.current;
      if (!gitTarget || !effectiveGitRef.current?.isGitRepo) {
        setStashCount(0);
        return;
      }
      try {
        const qs = new URLSearchParams({ repoPath: gitTarget });
        const data = await apiFetch<GitStashListResponse>(`/api/git/stashes?${qs.toString()}`);
        if (seq !== stashCountReqSeqRef.current) return;
        setStashCount(Array.isArray(data.stashes) ? data.stashes.length : 0);
      } catch {
        // Ignore transient stash count fetch errors
      }
    },
    [effectiveGitRef],
  );

  /**
   * The one place that decides what a repo change means for each tab: refresh the data of
   * the tab on screen now, and mark the others stale so they refresh when opened.
   */
  const invalidateRepoData = useCallback(
    (change: RepoChange, gitTarget: string | null) => {
      const tab = activeTabRef.current;
      if (change.files) files.invalidate(repoPathRef.current, tab === 'files');
      if (change.graph && gitTarget) graph.invalidate(gitTarget);
      if (change.links && gitTarget) issues.invalidateLinks(gitTarget);
    },
    [files.invalidate, graph.invalidate, issues.invalidateLinks, repoPathRef],
  );

  const refreshWorkspaces = useCallback(async () => {
    try {
      const data = await apiFetch<WorkspacesListResponse>('/api/workspaces');
      setWorkspaces(Array.isArray(data.workspaces) ? data.workspaces : []);
      return data;
    } catch {
      return null;
    }
  }, []);

  const applyAutoFollowSession = useCallback(
    async (activeSession: ActiveSessionMeta | null): Promise<boolean> => {
      if (workspaceLockedRef.current || !activeSession?.primaryWorkspace) return false;
      const targetPath = activeSession.primaryWorkspace;
      const followKey = `${activeSession.conversationId}::${targetPath}`;
      // A panel bound to its conversation must show that conversation's folder; if it drifted
      // to another one (not by the user, who would have locked the workspace), go back.
      const drifted =
        Boolean(panelConversationIdRef.current) &&
        followResolvedRef.current !== null &&
        repoPathRef.current !== followResolvedRef.current &&
        !pendingWorkspaceRef.current;
      if (followKey !== lastAutoFollowedKeyRef.current || drifted) {
        lastAutoFollowedKeyRef.current = followKey;
        if (targetPath !== repoPathRef.current || drifted) {
          await applyWorkspaceRef.current([targetPath]);
        }
        followResolvedRef.current = repoPathRef.current;
        return true;
      }
      return false;
    },
    [repoPathRef],
  );

  const populateWorkspace = useCallback(
    async (
      gitInfo: GitInfo,
      {
        skipWorkspacesRefresh = false,
        workspacePreset: suppliedPreset = undefined,
        initialTabOverride = null,
      }: {
        skipWorkspacesRefresh?: boolean;
        workspacePreset?: WorkspacePresetResponse | null;
        initialTabOverride?: TabId | null;
      } = {},
    ) => {
      const resolvedPath = gitInfo?.repoPath || null;
      const repoChanged = resolvedPath !== repoPathRef.current;

      let loadedPreset: WorkspacePresetResponse | null =
        suppliedPreset !== undefined ? suppliedPreset : null;
      if (suppliedPreset === undefined && resolvedPath) {
        try {
          loadedPreset = await apiFetch<WorkspacePresetResponse>(
            `/api/workspace/presets?repoPath=${encodeURIComponent(resolvedPath)}`,
          );
        } catch {
          loadedPreset = null;
        }
      }
      if (repoChanged || suppliedPreset !== undefined || loadedPreset !== null) {
        setWorkspacePreset(loadedPreset);
        workspacePresetRef.current = loadedPreset;
      }

      const explicitTab = initialTabOverride ?? pendingInitialTabRef.current;
      pendingInitialTabRef.current = null;
      if (explicitTab) {
        setActiveTab(explicitTab);
      } else if (repoChanged && loadedPreset?.exists) {
        setActiveTab(loadedPreset.preset.defaultTab);
      }

      if (repoChanged || suppliedPreset !== undefined) {
        if (loadedPreset?.exists) {
          setChangeScopeState(loadedPreset.preset.changeScope);
          setHideTestsState(loadedPreset.preset.hideTests);
          setAiDeliveryModeState(loadedPreset.preset.aiDeliveryMode);
        } else {
          setChangeScopeState(readFallbackChangeScope());
          setHideTestsState(readFallbackHideTests());
          setAiDeliveryModeState(readFallbackAiDeliveryMode());
        }
      }

      issues.closeDetail();
      target.openWorkspace(resolvedPath, gitInfo);
      const gitTarget = activeGitTargetPathRef.current;
      const targetGit = effectiveGitRef.current;
      if (repoChanged) {
        files.clear();
        issues.clear();
        graph.clear();
        setRecentFiles([]);
        setFileOpenRequest(null);
      } else {
        graph.setLimit(GIT_GRAPH_PAGE_SIZE);
      }

      const tab = activeTabRef.current;
      const tasks: Promise<unknown>[] = [files.refresh(resolvedPath)];
      if (!targetGit?.isGitRepo || !gitTarget) {
        issues.markUnavailable('not_git_repo');
        graph.markNotGitRepo();
        setStashCount(0);
      } else {
        tasks.push(refreshStashCount(gitTarget));
        if (!targetGit.remoteSlug) {
          issues.markUnavailable('no_github_remote');
        } else {
          issues.markAvailable();
          if (tab === 'issues') {
            tasks.push(issues.refreshList(gitTarget), issues.refreshLinks(gitTarget));
          }
        }
        if (tab === 'git-graph') {
          tasks.push(graph.refresh(gitTarget, { limit: GIT_GRAPH_PAGE_SIZE }));
        } else {
          graph.clearData();
        }
      }

      await Promise.all(tasks);
      if (!skipWorkspacesRefresh) {
        void refreshWorkspaces();
      }
    },
    [
      activeGitTargetPathRef,
      effectiveGitRef,
      files.clear,
      files.refresh,
      graph.clear,
      graph.clearData,
      graph.markNotGitRepo,
      graph.refresh,
      graph.setLimit,
      issues.clear,
      issues.closeDetail,
      issues.markAvailable,
      issues.markUnavailable,
      issues.refreshLinks,
      issues.refreshList,
      refreshStashCount,
      refreshWorkspaces,
      repoPathRef,
      setActiveTab,
      target.openWorkspace,
    ],
  );

  const hydrateWorkspace = useCallback(
    async (
      gitInfo: GitInfo,
      {
        skipWorkspacesRefresh = true,
        workspacePreset: suppliedPreset = undefined,
        initialTabOverride = null,
      }: {
        skipWorkspacesRefresh?: boolean;
        workspacePreset?: WorkspacePresetResponse | null;
        initialTabOverride?: TabId | null;
      } = {},
    ) => {
      const resolvedPath = gitInfo?.repoPath || null;
      if (!resolvedPath) return;
      const reqSeq = ++workspaceReqSeqRef.current;
      pendingWorkspaceRef.current = resolvedPath;
      setLoading(true);
      try {
        await populateWorkspace(gitInfo, {
          skipWorkspacesRefresh,
          workspacePreset: suppliedPreset,
          initialTabOverride,
        });
      } catch (err) {
        showToast(
          `워크스페이스 연결 오류: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      } finally {
        if (reqSeq === workspaceReqSeqRef.current) {
          pendingWorkspaceRef.current = null;
          setLoading(false);
        }
      }
    },
    [populateWorkspace, showToast],
  );

  const applyWorkspace = useCallback(
    async (uris: string[]) => {
      const first = Array.isArray(uris) && uris.length > 0 ? uris[0] : null;
      if (!first) {
        syncEpochRef.current += 1;
        setWorkspacePreset(null);
        workspacePresetRef.current = null;
        setChangeScopeState(readFallbackChangeScope());
        setHideTestsState(readFallbackHideTests());
        setAiDeliveryModeState(readFallbackAiDeliveryMode());
        target.clearWorkspace();
        files.clear();
        issues.clear();
        graph.clear();
        return;
      }
      const reqSeq = ++workspaceReqSeqRef.current;
      pendingWorkspaceRef.current = first;
      setLoading(true);
      try {
        const res = await apiFetch<{
          git: GitInfo;
          workspacePreset?: WorkspacePresetResponse | null;
          syncRevision?: { gitRev: number; issuesRev: number };
        }>('/api/workspace', {
          method: 'POST',
          body: JSON.stringify({
            workspaceUris: uris,
          }),
        });
        // A newer switch was requested while this one was in flight: let that one win.
        if (reqSeq !== workspaceReqSeqRef.current) return;
        syncEpochRef.current += 1;
        if (res.syncRevision) {
          syncRevRef.current = {
            gitRev: res.syncRevision.gitRev,
            issuesRev: res.syncRevision.issuesRev,
          };
        }
        await populateWorkspace(res.git, {
          workspacePreset: res.workspacePreset ?? undefined,
        });
      } catch (err) {
        showToast(
          `워크스페이스 연결 오류: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      } finally {
        // Only the latest requested switch ends the loading state.
        if (reqSeq === workspaceReqSeqRef.current) {
          pendingWorkspaceRef.current = null;
          setLoading(false);
        }
      }
    },
    [files.clear, graph.clear, issues.clear, populateWorkspace, showToast, target.clearWorkspace],
  );
  applyWorkspaceRef.current = applyWorkspace;

  const handleDeleteWorkspace = useCallback(
    async (targetPath: string) => {
      if (!targetPath || deletingWorkspacePath === targetPath) return;
      setDeletingWorkspacePath(targetPath);
      try {
        const res = await apiFetch<DeleteWorkspaceResponse>('/api/workspace', {
          method: 'DELETE',
          body: JSON.stringify({ repoPath: targetPath }),
        });
        const nextWorkspaces = Array.isArray(res.workspaces) ? res.workspaces : [];
        setWorkspaces(nextWorkspaces);
        if (targetPath === repoPathRef.current || res.removedPath === repoPathRef.current) {
          lastAutoFollowedKeyRef.current = null;
          followResolvedRef.current = null;
          setWorkspaceLocked(true);
          if (nextWorkspaces.length > 0) {
            await applyWorkspace([nextWorkspaces[0].repoPath]);
          } else {
            await applyWorkspace([]);
          }
        }
        const label = targetPath.split('/').filter(Boolean).pop() || targetPath;
        showToast(`"${label}" 워크스페이스를 목록에서 삭제했습니다.`);
      } catch (err) {
        showToast(
          `워크스페이스 삭제 실패: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      } finally {
        setDeletingWorkspacePath((prev) => (prev === targetPath ? null : prev));
      }
    },
    [applyWorkspace, deletingWorkspacePath, repoPathRef, setWorkspaceLocked, showToast],
  );

  const runUnifiedSync = useCallback(async (): Promise<boolean> => {
    if (syncInFlightRef.current) return false;
    syncInFlightRef.current = true;
    const epochAtStart = syncEpochRef.current;
    let hadChange = false;
    try {
      const workspaceRoot = repoPathRef.current;
      const gitTarget = activeGitTargetPathRef.current;
      const conversationId =
        panelConversationIdRef.current ||
        new URLSearchParams(window.location.search).get('conversationId') ||
        '';
      const qs = new URLSearchParams();
      if (workspaceRoot) qs.set('repoPath', workspaceRoot);
      if (gitTarget && gitTarget !== workspaceRoot) {
        qs.set('gitRepoPath', gitTarget);
      }
      if (conversationId) {
        qs.set('conversationId', conversationId);
        qs.set('mode', 'pinned');
      } else {
        qs.set('mode', 'auto');
      }
      qs.set('sinceGitRev', String(syncRevRef.current.gitRev));
      qs.set('sinceIssuesRev', String(syncRevRef.current.issuesRev));

      const data = await apiFetch<SyncResponse>(`/api/sync?${qs.toString()}`);
      if (syncEpochRef.current === epochAtStart) {
        syncRevRef.current = {
          gitRev: data.gitRev,
          issuesRev: data.issuesRev,
        };
      }

      if (workspaceRoot && repoPathRef.current === workspaceRoot) {
        if (data.changed?.git && data.git) {
          hadChange = true;
          const nextGitTarget = target.applyGitUpdate(data.git, workspaceRoot);
          const subChanged = data.gitChange?.changedSubRepoPath;
          const affectsTarget = !subChanged || subChanged === nextGitTarget;
          const refsMoved = data.gitChange?.refsChanged !== false && affectsTarget;
          invalidateRepoData(
            {
              graph: refsMoved,
              links: refsMoved && targetHasIssues(),
              files: Boolean(data.gitChange?.refsChanged || data.gitChange?.workingTreeChanged),
            },
            nextGitTarget,
          );
          if (refsMoved && nextGitTarget) {
            void refreshStashCount(nextGitTarget);
          }
        }
        if (data.changed?.issues) {
          hadChange = true;
          const currentGitTarget = activeGitTargetPathRef.current;
          const slug = data.issuesInvalidated?.remoteSlug || null;
          const activeSlug = effectiveGitRef.current?.remoteSlug || null;
          const targetsUs = !slug || !activeSlug || slug === activeSlug;
          if (currentGitTarget && targetHasIssues() && targetsUs) {
            issues.invalidateList(currentGitTarget, data.issuesInvalidated?.issueNumber);
          }
        }
      }

      if (!workspaceLockedRef.current && data.activeSession) {
        const followed = await applyAutoFollowSession(data.activeSession);
        if (followed) hadChange = true;
      }
      return hadChange;
    } catch {
      // Silently ignore transient polling errors
      return false;
    } finally {
      syncInFlightRef.current = false;
    }
  }, [
    activeGitTargetPathRef,
    applyAutoFollowSession,
    effectiveGitRef,
    invalidateRepoData,
    issues.invalidateList,
    refreshStashCount,
    repoPathRef,
    target.applyGitUpdate,
    targetHasIssues,
  ]);

  // Host Theme Sync
  useEffect(() => {
    syncThemeFromHost();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', syncThemeFromHost);
    return () => {
      media.removeEventListener('change', syncThemeFromHost);
    };
  }, []);

  // Workspace Subscription & Boot (supports MCP App and standalone local dev HTTP mode)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const bridgeReady = initHostBridge({
        onToolResult: (sc) => {
          if (cancelled || lastToolResultObjRef.current === sc) return;
          lastToolResultObjRef.current = sc;

          const hasWorkspaces = Array.isArray(sc.workspaces);
          if (hasWorkspaces) {
            setWorkspaces(sc.workspaces as WorkspaceSummary[]);
          }
          const rawInitialTab = sc.initialTab;
          const initialTabOverride: TabId | null =
            rawInitialTab === 'files' ||
            rawInitialTab === 'issues' ||
            rawInitialTab === 'git-graph' ||
            rawInitialTab === 'memo'
              ? rawInitialTab
              : null;
          if (initialTabOverride) {
            pendingInitialTabRef.current = initialTabOverride;
            setActiveTab(initialTabOverride);
          }
          const toolPreset =
            sc.workspacePreset && typeof sc.workspacePreset === 'object'
              ? (sc.workspacePreset as WorkspacePresetResponse)
              : undefined;
          if (typeof sc.panelConversationId === 'string' && sc.panelConversationId.trim()) {
            panelConversationIdRef.current = sc.panelConversationId.trim();
            setPanelConversationId(panelConversationIdRef.current);
          }
          const revObj = sc.syncRevision as { gitRev?: unknown; issuesRev?: unknown } | undefined;
          if (revObj && typeof revObj === 'object') {
            syncEpochRef.current += 1;
            syncRevRef.current = {
              gitRev: typeof revObj.gitRev === 'number' ? revObj.gitRev : 0,
              issuesRev: typeof revObj.issuesRev === 'number' ? revObj.issuesRev : 0,
            };
          }

          const toolRepoPath = typeof sc.repoPath === 'string' ? sc.repoPath.trim() : '';
          if (toolRepoPath) {
            if (typeof sc.conversationId === 'string' && sc.conversationId.trim()) {
              lastAutoFollowedKeyRef.current = `${sc.conversationId.trim()}::${toolRepoPath}`;
            }
            const toolGit = sc.git && typeof sc.git === 'object' ? (sc.git as GitInfo) : null;
            if (toolRepoPath !== repoPathRef.current) {
              const openPromise = toolGit?.repoPath
                ? hydrateWorkspace(toolGit, {
                    skipWorkspacesRefresh: hasWorkspaces,
                    workspacePreset: toolPreset,
                    initialTabOverride,
                  })
                : applyWorkspace([toolRepoPath]);
              void openPromise.then(() => {
                followResolvedRef.current = repoPathRef.current;
              });
            } else {
              followResolvedRef.current = repoPathRef.current;
            }
          } else if (sc.activeSession && typeof sc.activeSession === 'object') {
            void applyAutoFollowSession(sc.activeSession as ActiveSessionMeta);
          }
        },
      });

      await bridgeReady;
      if (cancelled) return;
      if (isMcpAppMode()) await waitForInitialToolResult(1500);
      if (cancelled) return;

      // Already hydrated via initial MCP tool result: skip redundant workspaces & workspace open RPCs.
      if (repoPathRef.current || pendingWorkspaceRef.current) return;

      const repoParam = getUrlRepoPath();
      if (repoParam) {
        await applyWorkspace([repoParam]);
        return;
      }

      const wsData = await refreshWorkspaces();
      // The panel's own folder (from its tool result) is already being opened: don't replace it
      // with the server-wide last active workspace, which another panel may have just set.
      if (cancelled || repoPathRef.current || pendingWorkspaceRef.current) return;
      const defaultPath = wsData?.activeRepoPath || wsData?.workspaces?.[0]?.repoPath || null;
      if (defaultPath) {
        await applyWorkspace([defaultPath]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    applyAutoFollowSession,
    applyWorkspace,
    hydrateWorkspace,
    refreshWorkspaces,
    repoPathRef,
    setActiveTab,
  ]);

  // Unified lightweight sync with adaptive backoff while unfocused & idle
  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    let currentDelayMs: number | null = null;
    let lastActivityAt = Date.now();
    let focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      currentDelayMs = null;
    };

    const scheduleNext = () => {
      clearTimer();
      if (cancelled) return;
      const delay = computeSyncPollDelayMs({
        isVisible: document.visibilityState === 'visible',
        isFocused: focused,
        idleMs: Date.now() - lastActivityAt,
      });
      if (delay === null) return;
      currentDelayMs = delay;
      timerId = window.setTimeout(() => {
        void tick();
      }, delay);
    };

    const tick = async () => {
      clearTimer();
      if (cancelled || document.visibilityState !== 'visible') return;
      const hadChange = await runUnifiedSync();
      if (cancelled) return;
      if (hadChange) lastActivityAt = Date.now();
      scheduleNext();
    };

    const onFocus = () => {
      focused = true;
      lastActivityAt = Date.now();
      clearTimer();
      if (document.visibilityState === 'visible') {
        void tick();
      }
    };

    const onBlur = () => {
      focused = false;
      lastActivityAt = Date.now();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
        lastActivityAt = Date.now();
        clearTimer();
        void tick();
      } else {
        clearTimer();
      }
    };

    const onUserActivity = () => {
      lastActivityAt = Date.now();
      if (currentDelayMs !== null && currentDelayMs > SYNC_BASE_INTERVAL_MS) {
        scheduleNext();
      }
    };

    if (!isMcpAppMode()) {
      void tick();
    } else {
      scheduleNext();
    }

    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pointerdown', onUserActivity, { passive: true });
    window.addEventListener('keydown', onUserActivity, { passive: true });
    return () => {
      cancelled = true;
      clearTimer();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pointerdown', onUserActivity);
      window.removeEventListener('keydown', onUserActivity);
    };
  }, [runUnifiedSync]);

  // Coming back to the panel: let the tab on screen pick up changes made elsewhere.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return;
      const tab = activeTabRef.current;
      if (tab === 'files') files.syncOnFocus(repoPathRef.current);
      const gitTarget = activeGitTargetPathRef.current;
      if (tab === 'issues' && gitTarget && targetHasIssues()) issues.syncOnFocus(gitTarget);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [activeGitTargetPathRef, files.syncOnFocus, issues.syncOnFocus, repoPathRef, targetHasIssues]);

  const handleTabChange = (next: TabId) => {
    setActiveTab(next);
    const gitTarget = activeGitTargetPathRef.current;
    if (next === 'files') files.activate(repoPathRef.current);
    if (next === 'issues' && targetHasIssues()) issues.activate(gitTarget);
    if (next === 'git-graph')
      graph.activate(gitTarget, Boolean(effectiveGitRef.current?.isGitRepo));
  };

  const openIssueDetail = async (
    num: number | null,
    options?: { force?: boolean; silent?: boolean },
  ) => {
    if (!num) {
      issues.closeDetail();
      return;
    }
    const gitTarget = activeGitTargetPathRef.current || '';
    if (!options?.silent) {
      setActiveTab('issues');
      if (targetHasIssues()) issues.ensureLoaded(gitTarget);
    }
    await issues.loadDetail(gitTarget, num, options);
  };

  const startAgentFromIssue = async (issue: GitHubIssue) => {
    const prompt = [
      `GitHub 이슈 #${issue.number} ("${issue.title}") 작업을 시작합니다.`,
      issue.body ? `\n[이슈 내용]\n${issue.body}\n` : '',
      `이슈 요구사항을 분석하고 '/plan' 관점으로 구현 계획을 세워주세요.`,
    ].join('\n');
    const res = await startAgentConversation(prompt);
    if (res.ok) {
      showToast(`#${issue.number} 기반 새 대화를 시작했습니다.`);
    } else {
      showToast(`새 대화 시작 실패: ${res.error || '알 수 없는 오류'}`, true);
    }
  };

  const jumpToIssueCommits = (issueNumber: number, focusSha?: string) => {
    const links = issues.gitLinks;
    const commits: GitGraphCommit[] = (links?.issues?.[String(issueNumber)]?.commitShas || [])
      .map((sha) => links?.commitsBySha?.[sha])
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    const issueTitle =
      issues.selectedDetail?.number === issueNumber
        ? issues.selectedDetail.title
        : issues.issues.find((i) => i.number === issueNumber)?.title;
    graph.showIssueCommits(issueNumber, issueTitle, commits, focusSha);
    setActiveTab('git-graph');
  };

  const jumpToTagCommits = (tagName: string, prevTag: string | null, isUnreleased = false) => {
    const gitTarget = activeGitTargetPathRef.current;
    if (!gitTarget) return;
    setActiveTab('git-graph');
    void graph.showTagCommits(
      gitTarget,
      tagName,
      prevTag,
      isUnreleased,
      () => activeGitTargetPathRef.current === gitTarget,
    );
  };

  const jumpToBranchCommits = (branchName: string, issueNumber?: number) => {
    const gitTarget = activeGitTargetPathRef.current;
    if (!gitTarget) return;
    setActiveTab('git-graph');
    void graph.showBranchCommits(
      gitTarget,
      branchName,
      issueNumber,
      () => activeGitTargetPathRef.current === gitTarget,
    );
  };

  const handleSelectSubRepo = (nextSubRepoPath: string) => {
    const nextSub = target.selectSubRepo(nextSubRepoPath);
    issues.clear();
    graph.clear();
    if (!nextSub?.remoteSlug) {
      issues.markUnavailable('no_github_remote');
    } else {
      issues.markAvailable();
      if (activeTabRef.current === 'issues') {
        void issues.refreshList(nextSubRepoPath);
        void issues.refreshLinks(nextSubRepoPath);
      }
    }
    if (activeTabRef.current === 'git-graph') {
      void graph.refresh(nextSubRepoPath, { limit: GIT_GRAPH_PAGE_SIZE });
    }
    void refreshStashCount(nextSubRepoPath);
  };

  const jumpToCommit = (sha: string, targetSubRepoPath?: string | null) => {
    let gitTarget = activeGitTargetPathRef.current;
    if (targetSubRepoPath && targetSubRepoPath !== gitTarget) {
      const nextSub = subRepos.find((sr) => sr.repoPath === targetSubRepoPath);
      if (nextSub) {
        handleSelectSubRepo(targetSubRepoPath);
        gitTarget = targetSubRepoPath;
      }
    }
    if (!gitTarget) return;
    setActiveTab('git-graph');
    void graph.focusCommit(gitTarget, sha, () => activeGitTargetPathRef.current === gitTarget);
  };

  const jumpToIssueFromFile = (issueNumber: number, targetSubRepoPath?: string | null) => {
    if (targetSubRepoPath && targetSubRepoPath !== activeGitTargetPathRef.current) {
      const nextSub = subRepos.find((sr) => sr.repoPath === targetSubRepoPath);
      if (nextSub) {
        handleSelectSubRepo(targetSubRepoPath);
      }
    }
    void openIssueDetail(issueNumber);
  };

  const refreshAll = async () => {
    setLoading(true);
    issues.forgetDetails();
    try {
      const gitTarget = activeGitTargetPathRef.current;
      const tab = activeTabRef.current;
      const tasks: Promise<unknown>[] = [
        target.refreshState(repoPath),
        files.refresh(repoPath),
        runUnifiedSync(),
      ];
      if (gitTarget && effectiveGitRef.current?.isGitRepo) {
        tasks.push(refreshStashCount(gitTarget));
      }
      if (tab === 'issues' && gitTarget && targetHasIssues()) {
        tasks.push(issues.refreshList(gitTarget, { force: true }));
        tasks.push(issues.refreshLinks(gitTarget, { force: true }));
      } else {
        issues.markStale();
      }
      if (tab === 'git-graph' && gitTarget && effectiveGitRef.current?.isGitRepo) {
        tasks.push(graph.refresh(gitTarget));
      } else {
        graph.invalidate(null);
      }
      await Promise.all(tasks);
    } finally {
      setLoading(false);
    }
  };

  /** Run an issue change from the panel, then show the issue as GitHub now has it. */
  const runIssueAction = async (
    num: number,
    request: () => Promise<{ issue?: GitHubIssue }>,
    doneMessage: string,
    { rethrow = false } = {},
  ) => {
    const gitTarget = activeGitTargetPathRef.current;
    if (!gitTarget) return;
    try {
      const res = await request();
      issues.rememberDetail(gitTarget, num, res.issue ?? null);
      if (res.issue) issues.setSelectedDetail(res.issue);
      await issues.refreshList(gitTarget, { force: true });
      showToast(doneMessage);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
      if (rethrow) throw err;
    }
  };

  const handleFileOpened = useCallback((path: string) => {
    setRecentFiles((prev) => [path, ...prev.filter((p) => p !== path)].slice(0, 8));
  }, []);

  const openMemoById = useCallback(
    (memoId: string) => {
      memos.selectNote(memoId);
      setActiveTab('memo');
      memoOpenReqSeqRef.current += 1;
      setMemoOpenRequest({ id: memoId, seq: memoOpenReqSeqRef.current });
    },
    [memos.selectNote, setActiveTab],
  );

  const handleCreateMemoForFile = useCallback(
    (filePath: string) => {
      const root = repoPathRef.current;
      if (!root) return;
      const baseName = filePath.split('/').filter(Boolean).pop() || filePath;
      const created = memos.addNote({
        title: `${baseName} 메모`,
        links: { files: [{ repoPath: root, path: filePath }] },
      });
      setActiveTab('memo');
      memoOpenReqSeqRef.current += 1;
      setMemoOpenRequest({ id: created.id, seq: memoOpenReqSeqRef.current });
      showToast(`파일에 연결된 메모를 만들었습니다: ${baseName}`);
    },
    [memos.addNote, repoPathRef, setActiveTab, showToast],
  );

  const handleLinkExistingMemoToFile = useCallback(
    (memoId: string, filePath: string) => {
      const root = repoPathRef.current;
      if (!root) return;
      memos.linkFile(memoId, { repoPath: root, path: filePath });
      showToast(`메모에 파일을 연결했습니다: ${filePath}`);
    },
    [memos.linkFile, repoPathRef, showToast],
  );

  const handleUnlinkMemoFromFile = useCallback(
    (memoId: string, filePath: string) => {
      const root = repoPathRef.current;
      if (!root) return;
      memos.unlinkFile(memoId, { repoPath: root, path: filePath });
    },
    [memos.unlinkFile, repoPathRef],
  );

  const handleCreateMemoForIssue = useCallback(
    (issue: GitHubIssue) => {
      const gitTarget = activeGitTargetPathRef.current;
      const slug = effectiveGitRef.current?.remoteSlug ?? null;
      const created = memos.addNote({
        title: `#${issue.number} 메모`,
        links: {
          issues: [
            {
              number: issue.number,
              repoPath: gitTarget,
              remoteSlug: slug,
              titleSnapshot: issue.title,
            },
          ],
        },
      });
      setActiveTab('memo');
      memoOpenReqSeqRef.current += 1;
      setMemoOpenRequest({ id: created.id, seq: memoOpenReqSeqRef.current });
      showToast(`#${issue.number} 이슈에 연결된 메모를 만들었습니다.`);
    },
    [activeGitTargetPathRef, effectiveGitRef, memos.addNote, setActiveTab, showToast],
  );

  const handleLinkExistingMemoToIssue = useCallback(
    (memoId: string, issue: GitHubIssue) => {
      memos.linkIssue(memoId, {
        number: issue.number,
        repoPath: activeGitTargetPathRef.current,
        remoteSlug: effectiveGitRef.current?.remoteSlug ?? null,
        titleSnapshot: issue.title,
      });
      showToast(`메모에 #${issue.number} 이슈를 연결했습니다.`);
    },
    [activeGitTargetPathRef, effectiveGitRef, memos.linkIssue, showToast],
  );

  const handleUnlinkMemoFromIssue = useCallback(
    (memoId: string, issueNumber: number) => {
      memos.unlinkIssue(memoId, {
        number: issueNumber,
        repoPath: activeGitTargetPathRef.current,
        remoteSlug: effectiveGitRef.current?.remoteSlug ?? null,
      });
    },
    [activeGitTargetPathRef, effectiveGitRef, memos.unlinkIssue],
  );

  const handlePromoteMemoToIssue = useCallback(
    (note: MemoNote) => {
      const draft = formatMemoIssueDraft(note);
      setIssueModalState({ open: true, issue: null, draft });
      void issues.ensureLabels(activeGitTargetPathRef.current);
    },
    [activeGitTargetPathRef, issues.ensureLabels],
  );

  const handleJumpToFileFromMemo = useCallback(
    (link: MemoFileLink, exists: boolean) => {
      const curRoot = (repoPathRef.current || '').replace(/\/+$/, '');
      const linkRoot = link.repoPath.replace(/\/+$/, '');
      if (linkRoot && curRoot && linkRoot !== curRoot) {
        const folder = linkRoot.split('/').filter(Boolean).pop() || linkRoot;
        showToast(`다른 워크스페이스(${folder})의 파일입니다: ${link.path}`, true);
        return;
      }
      if (!exists) {
        const isGitDeleted = Boolean(
          files.fileTree?.changedFiles?.some((f) => f.path === link.path && f.status === 'D'),
        );
        if (isGitDeleted) {
          setActiveTab('files');
          openFileReqSeqRef.current += 1;
          setFileOpenRequest({ path: link.path, viewMode: 'diff', seq: openFileReqSeqRef.current });
          return;
        }
        showToast(`파일을 찾을 수 없습니다 (삭제되었거나 이동됨): ${link.path}`, true);
        return;
      }
      setActiveTab('files');
      openFileReqSeqRef.current += 1;
      setFileOpenRequest({ path: link.path, seq: openFileReqSeqRef.current });
    },
    [files.fileTree?.changedFiles, repoPathRef, setActiveTab, showToast],
  );

  const handleJumpToIssueFromMemo = (link: MemoIssueLink) => {
    const curSlug = effectiveGitRef.current?.remoteSlug?.toLowerCase() || '';
    const linkSlug = link.remoteSlug?.toLowerCase() || '';
    if (linkSlug && curSlug && linkSlug !== curSlug) {
      showToast(`다른 저장소(${link.remoteSlug})의 이슈 #${link.number}입니다.`, true);
      return;
    }
    void openIssueDetail(link.number);
  };

  // Global Cmd+K / Ctrl+K shortcut to toggle the quick-jump command palette.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        (ev.metaKey || ev.ctrlKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'k'
      ) {
        ev.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleChangeScope = useCallback((next: ChangeScope) => {
    setChangeScopeState(next);
    if (!workspacePresetRef.current?.exists) {
      writeStoredPref(CHANGE_SCOPE_KEY, next);
    }
  }, []);

  const handleToggleHideTests = useCallback(() => {
    setHideTestsState((prev) => {
      const next = !prev;
      if (!workspacePresetRef.current?.exists) {
        writeStoredPref(HIDE_TESTS_KEY, next ? '1' : '0');
      }
      return next;
    });
  }, []);

  const handleChangeAiDeliveryMode = useCallback((next: PromptDeliveryMode) => {
    setAiDeliveryModeState(next);
    if (!workspacePresetRef.current?.exists) {
      writeStoredPref(AI_DELIVERY_KEY, next);
    }
  }, []);

  const handlePresetChanged = useCallback(
    (nextRecord: WorkspacePresetResponse) => {
      const prev = workspacePresetRef.current?.preset;
      const branchRulesChanged =
        (prev?.devBranch ?? null) !== (nextRecord.preset.devBranch ?? null) ||
        (prev?.mainBranch ?? null) !== (nextRecord.preset.mainBranch ?? null);
      setWorkspacePreset(nextRecord);
      workspacePresetRef.current = nextRecord;
      if (nextRecord.exists) {
        setChangeScopeState(nextRecord.preset.changeScope);
        setHideTestsState(nextRecord.preset.hideTests);
        setAiDeliveryModeState(nextRecord.preset.aiDeliveryMode);
      } else {
        setChangeScopeState(readFallbackChangeScope());
        setHideTestsState(readFallbackHideTests());
        setAiDeliveryModeState(readFallbackAiDeliveryMode());
      }
      if (branchRulesChanged) {
        setBranchPresetRev((n) => n + 1);
        const gitTarget = activeGitTargetPathRef.current;
        if (gitTarget && targetHasIssues()) {
          issues.invalidateLinks(gitTarget);
        }
        if (gitTarget && effectiveGitRef.current?.isGitRepo) {
          graph.invalidate(gitTarget);
        }
      }
    },
    [
      activeGitTargetPathRef,
      effectiveGitRef,
      graph.invalidate,
      issues.invalidateLinks,
      targetHasIssues,
    ],
  );

  const checksSummary = useMemo(() => {
    const runs = Object.values(checks.runsByCheckId);
    if (checks.isRunning) {
      const activeRun = checks.activeCheckId ? checks.runsByCheckId[checks.activeCheckId] : null;
      return {
        status: 'running' as const,
        label: activeRun ? `${activeRun.label}…` : '실행 중…',
        hasChecks: checks.checks.length > 0,
      };
    }
    const failedCount = runs.filter(
      (r) => r.status === 'failed' || r.status === 'timed_out',
    ).length;
    const passedCount = runs.filter((r) => r.status === 'passed').length;
    const lastEnded = runs
      .filter((r) => r.endedAt)
      .sort((a, b) => String(b.endedAt || '').localeCompare(String(a.endedAt || '')))[0];
    const durText = lastEnded ? formatDurationMs(lastEnded.durationMs) : '';
    if (failedCount > 0) {
      return {
        status: 'failed' as const,
        label: `실패 ${failedCount}${durText ? ` · ${durText}` : ''}`,
        hasChecks: checks.checks.length > 0,
      };
    }
    if (passedCount > 0) {
      return {
        status: 'passed' as const,
        label: `통과 ${passedCount}/${checks.checks.length || passedCount}${durText ? ` · ${durText}` : ''}`,
        hasChecks: checks.checks.length > 0,
      };
    }
    return {
      status: 'idle' as const,
      label: '점검',
      hasChecks: checks.checks.length > 0,
    };
  }, [checks.checks.length, checks.runsByCheckId, checks.isRunning, checks.activeCheckId]);

  const quickActions = useMemo<PaletteQuickAction[]>(() => {
    if (!repoPath) return [];
    const actions: PaletteQuickAction[] = [
      {
        id: 'workspace-presets',
        title: '워크스페이스 프리셋 설정 열기',
        subtitle: '기본 탭, 변경 파일 필터, AI 전달 방식, 기준 브랜치 규칙',
        keywords: ['preset', 'settings', 'branch', '설정', '프리셋', '브랜치'],
        badge: workspacePreset?.isCustomized ? '적용 중' : undefined,
        icon: <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--ui-primary)]" />,
        onSelect: () => setPresetDialogOpen(true),
      },
      {
        id: 'workspace-checks-dashboard',
        title: '품질 점검 대시보드 열기',
        subtitle: '테스트·타입·린트·빌드 실행 상태 및 출력 로그 확인',
        keywords: ['check', 'test', 'typecheck', 'lint', 'build', '점검', '테스트', '빌드'],
        badge: checksSummary.status === 'idle' ? undefined : checksSummary.label,
        icon: <Terminal className="h-3.5 w-3.5 text-[var(--ui-primary)]" />,
        onSelect: () => setChecksDialogOpen(true),
      },
    ];
    for (const item of checks.checks.filter((c) => c.primary)) {
      actions.push({
        id: `run-check:${item.id}`,
        title: `점검 실행: ${item.label}`,
        subtitle: item.commandPreview,
        keywords: ['check', 'run', item.category, item.label, '점검', '실행'],
        icon: <Play className="h-3.5 w-3.5 text-[var(--ui-ok)]" />,
        onSelect: () => {
          setChecksDialogOpen(true);
          void checks.runCheck(item.id);
        },
      });
    }
    return actions;
  }, [repoPath, workspacePreset?.isCustomized, checksSummary, checks.checks, checks.runCheck]);

  const fileTree = files.fileTree;
  const gitGraph = graph.graph;
  const changedCount =
    files.stale && (git?.isGitRepo || git?.isMultiRepo)
      ? (git?.dirtyCount ?? fileTree?.changedFiles.length ?? 0)
      : (fileTree?.changedFiles.length ?? 0);
  const issuesLoaded = issues.isLoadedFor(activeGitTargetPath);
  const openIssuesCount = issues.issues.filter(
    (i) => String(i.state).toUpperCase() !== 'CLOSED',
  ).length;
  const branchIssueNumber = extractIssueNumberFromBranch(effectiveGit?.branch, {
    branchRules: workspacePreset?.preset ?? null,
  });
  const canJumpToIssue = Boolean(effectiveGit?.isGitRepo && effectiveGit?.remoteSlug);

  return (
    <div className="flex h-full w-full flex-col bg-[var(--ui-bg)] text-[var(--ui-fg)]">
      <HeaderBar
        repoPath={repoPath}
        git={git}
        branchIssueNumber={branchIssueNumber}
        canJumpToIssue={canJumpToIssue}
        workspaces={workspaces}
        workspaceLocked={workspaceLocked}
        followsPanelConversation={Boolean(panelConversationId)}
        loading={loading}
        deletingWorkspacePath={deletingWorkspacePath}
        presetCustomized={Boolean(workspacePreset?.isCustomized)}
        checksSummary={checksSummary}
        onSelectWorkspace={(nextPath) => {
          setWorkspaceLocked(true);
          void applyWorkspace([nextPath]);
        }}
        onDeleteWorkspace={(targetPath) => void handleDeleteWorkspace(targetPath)}
        onEnableAutoFollow={() => {
          setWorkspaceLocked(false);
          lastAutoFollowedKeyRef.current = null;
          void runUnifiedSync();
        }}
        onRefresh={refreshAll}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenChecksDialog={() => setChecksDialogOpen(true)}
        onOpenPresetDialog={() => setPresetDialogOpen(true)}
        onJumpToIssue={(num) => void openIssueDetail(num)}
      />

      {toast ? (
        // Floating so it never pushes the panel content around; ignores clicks.
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center px-3.5">
          <div
            key={toast.msg}
            role="status"
            aria-live="polite"
            className={`hub-toast max-w-full break-words rounded-md border px-3 py-2 text-xs shadow-lg ${
              toast.isError
                ? 'border-[color-mix(in_srgb,var(--ui-bad)_40%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_12%,var(--ui-card))] text-[var(--ui-bad)]'
                : 'border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-primary)_10%,var(--ui-card))] text-[var(--ui-fg)]'
            }`}
          >
            {toast.msg}
          </div>
        </div>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={(v) => handleTabChange(v as TabId)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList aria-label="Dev Flow 탭" className="shrink-0">
          <TabsTrigger value="files">
            File
            {changedCount > 0 ? (
              <span className="font-mono-code tabular text-[var(--ui-changed)]">
                {changedCount}
              </span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="issues">
            Issue
            {issuesLoaded ? (
              <span className="font-mono-code tabular text-[var(--ui-muted)]">
                {openIssuesCount}
              </span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="git-graph">
            Graph
            {gitGraph?.available && gitGraph.commits.length > 0 ? (
              <span className="font-mono-code tabular text-[var(--ui-muted)]">
                {gitGraph.commits.length}
                {gitGraph.hasMore ? '+' : ''}
              </span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="memo">Memo</TabsTrigger>
          {effectiveGit?.branch ? (
            // biome-ignore lint/a11y: not a control; focusable only so keyboard users can reveal the full branch name
            <div
              // biome-ignore lint/a11y/noNoninteractiveTabindex: lets keyboard users open the branch tooltip
              tabIndex={0}
              onMouseEnter={() => {
                const el = branchTextRef.current;
                if (el && el.scrollWidth > el.clientWidth) {
                  setBranchPopoverOpen(true);
                }
              }}
              onMouseLeave={() => setBranchPopoverOpen(false)}
              onFocus={() => {
                const el = branchTextRef.current;
                if (el && el.scrollWidth > el.clientWidth) {
                  setBranchPopoverOpen(true);
                }
              }}
              onBlur={() => setBranchPopoverOpen(false)}
              aria-label={`현재 브랜치 ${effectiveGit.branch}`}
              className="relative ml-auto hidden min-w-0 max-w-[120px] items-center justify-end gap-1 pl-2 text-[11.5px] text-[var(--ui-muted)] outline-none cursor-default min-[400px]:flex sm:max-w-[180px]"
            >
              <GitBranch className="h-3 w-3 shrink-0" />
              <span ref={branchTextRef} className="font-mono-code truncate">
                {effectiveGit.branch}
              </span>
              {branchPopoverOpen ? (
                <div
                  role="tooltip"
                  className="pointer-events-none absolute right-0 top-full z-50 mt-1 max-w-[260px] break-all rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] px-2.5 py-1.5 font-mono-code text-[11px] text-[var(--ui-fg)] shadow-lg"
                >
                  {activeSubRepo
                    ? `${activeSubRepo.relPath} · ${effectiveGit.branch}`
                    : effectiveGit.branch}
                </div>
              ) : null}
            </div>
          ) : null}
        </TabsList>

        <TabsContent
          value="files"
          forceMount
          className="hidden flex-col overflow-hidden data-[state=active]:flex"
        >
          <FileExplorerTab
            repoPath={repoPath}
            treeData={fileTree}
            loading={files.loading}
            includeIgnored={files.includeIgnored}
            isActive={activeTab === 'files'}
            stashCount={stashCount}
            gitBranch={effectiveGit?.branch ?? null}
            canJumpToIssue={canJumpToIssue}
            openFileRequest={fileOpenRequest}
            changeScope={changeScope}
            hideTests={hideTests}
            aiDeliveryMode={aiDeliveryMode}
            branchPresetRev={branchPresetRev}
            onChangeScope={handleChangeScope}
            onToggleHideTests={handleToggleHideTests}
            onChangeAiDeliveryMode={handleChangeAiDeliveryMode}
            memos={memos.notes}
            onActiveFileChange={setActiveFilePath}
            onOpenMemo={openMemoById}
            onCreateMemoForFile={handleCreateMemoForFile}
            onLinkExistingMemoToFile={handleLinkExistingMemoToFile}
            onUnlinkMemoFromFile={handleUnlinkMemoFromFile}
            onFileOpened={handleFileOpened}
            onJumpToIssue={jumpToIssueFromFile}
            onJumpToCommit={jumpToCommit}
            onOpenStashDialog={() => setStashDialogOpen(true)}
            onToggleIncludeIgnored={() => files.toggleIncludeIgnored(repoPath)}
            onRefreshTree={() => void files.refresh(repoPath)}
            onNotify={showToast}
          />
        </TabsContent>

        <TabsContent
          value="issues"
          forceMount
          className="hidden flex-col overflow-hidden data-[state=active]:flex"
        >
          {mountedTabs.issues ? (
            <IssuesTab
              repoPath={activeGitTargetPath}
              isActive={activeTab === 'issues'}
              subRepos={subRepos}
              selectedSubRepoPath={activeSubRepo?.repoPath ?? null}
              onSelectSubRepo={handleSelectSubRepo}
              issues={issues.issues}
              issuesLoading={issues.loading}
              issuesAvailable={issues.available}
              issuesReason={issues.reason}
              issueView={issues.view}
              issueSearch={issues.search}
              gitBranch={effectiveGit?.branch ?? null}
              branchIssueNumber={branchIssueNumber}
              gitLinks={issues.gitLinks}
              selectedDetail={issues.selectedDetail}
              detailLoading={issues.detailLoading}
              remoteSlug={effectiveGit?.remoteSlug ?? null}
              memos={memos.notes}
              onOpenMemo={openMemoById}
              onCreateLinkedMemoForIssue={handleCreateMemoForIssue}
              onLinkExistingMemoToIssue={handleLinkExistingMemoToIssue}
              onUnlinkMemoFromIssue={handleUnlinkMemoFromIssue}
              onViewChange={issues.setView}
              onSearchChange={issues.setSearch}
              onSelectIssue={(num) => void openIssueDetail(num)}
              onOpenCreateIssue={() => {
                setIssueModalState({ open: true, issue: null, draft: null });
                void issues.ensureLabels(activeGitTargetPathRef.current);
              }}
              onOpenEditIssue={(issue) => {
                setIssueModalState({ open: true, issue, draft: null });
                void issues.ensureLabels(activeGitTargetPathRef.current);
              }}
              onOpenCloseIssue={(num) => setCloseModalState({ open: true, issueNumber: num })}
              onReopenIssue={(num) =>
                runIssueAction(
                  num,
                  () =>
                    apiFetch<{ issue: GitHubIssue }>('/api/issues/reopen', {
                      method: 'POST',
                      body: JSON.stringify({
                        repoPath: activeGitTargetPathRef.current,
                        number: num,
                      }),
                    }),
                  `#${num} 이슈를 다시 열었습니다.`,
                )
              }
              onStartAgentTask={(issue) => void startAgentFromIssue(issue)}
              onPostComment={async (num, body) => {
                const gitTarget = activeGitTargetPathRef.current;
                if (!gitTarget) return;
                try {
                  await apiFetch('/api/issues/comment', {
                    method: 'POST',
                    body: JSON.stringify({ repoPath: gitTarget, number: num, body }),
                  });
                  issues.rememberDetail(gitTarget, num, null);
                  showToast(`#${num}에 코멘트를 등록했습니다.`);
                  await openIssueDetail(num, { force: true });
                } catch (err) {
                  showToast(err instanceof Error ? err.message : String(err), true);
                }
              }}
              onJumpToIssueCommits={jumpToIssueCommits}
              onJumpToTagCommits={jumpToTagCommits}
              onJumpToBranchCommits={jumpToBranchCommits}
            />
          ) : null}
        </TabsContent>

        <TabsContent
          value="git-graph"
          forceMount
          className="hidden flex-col overflow-hidden data-[state=active]:flex"
        >
          {mountedTabs['git-graph'] ? (
            <GitGraphTab
              repoPath={activeGitTargetPath}
              isActive={activeTab === 'git-graph'}
              subRepos={subRepos}
              selectedSubRepoPath={activeSubRepo?.repoPath ?? null}
              onSelectSubRepo={handleSelectSubRepo}
              graph={gitGraph}
              scope={graph.scope}
              loading={graph.loading}
              graphFilter={graph.filter}
              focusedShaRequest={graph.focusedShaRequest}
              canJumpToIssue={canJumpToIssue}
              stashCount={stashCount}
              onOpenStashDialog={() => setStashDialogOpen(true)}
              onScopeChange={(nextScope) => graph.changeScope(activeGitTargetPath, nextScope)}
              onLoadMore={() => graph.loadMore(activeGitTargetPath)}
              onClearFilter={() =>
                graph.clearFilter(
                  activeGitTargetPath,
                  Boolean(effectiveGit?.isGitRepo),
                  Boolean(gitGraph),
                )
              }
              onJumpToIssue={(num) => void openIssueDetail(num)}
            />
          ) : null}
        </TabsContent>

        <TabsContent
          value="memo"
          forceMount
          className="hidden flex-col overflow-hidden data-[state=active]:flex"
        >
          {mountedTabs.memo ? (
            <Suspense fallback={<LazyPaneFallback />}>
              <MemoTab
                notes={memos.notes}
                activeId={memos.activeId}
                loading={memos.loading}
                saveStatus={memos.saveStatus}
                onSelectNote={memos.selectNote}
                onUpdateContent={memos.updateContent}
                onAddNote={() => memos.addNote()}
                onRenameNote={memos.renameNote}
                onDeleteNote={memos.deleteNote}
                onTogglePin={memos.togglePin}
                onLinkFile={memos.linkFile}
                onUnlinkFile={memos.unlinkFile}
                onLinkIssue={memos.linkIssue}
                onUnlinkIssue={memos.unlinkIssue}
                repoPath={repoPath}
                activeFilePath={activeFilePath}
                remoteSlug={effectiveGit?.remoteSlug ?? null}
                canJumpToIssue={canJumpToIssue}
                branchIssueNumber={branchIssueNumber}
                issues={issues.issues}
                issuesLoaded={issuesLoaded}
                onEnsureIssuesLoaded={() => {
                  if (activeGitTargetPathRef.current && targetHasIssues()) {
                    issues.ensureLoaded(activeGitTargetPathRef.current);
                  }
                }}
                onPromoteToIssue={handlePromoteMemoToIssue}
                onJumpToFile={handleJumpToFileFromMemo}
                onJumpToIssue={handleJumpToIssueFromMemo}
                onNotify={showToast}
                requestedMemoId={memoOpenRequest}
              />
            </Suspense>
          ) : null}
        </TabsContent>
      </Tabs>

      <IssueModal
        open={issueModalState.open}
        issue={issueModalState.issue}
        draft={issueModalState.draft}
        availableLabels={issues.labels}
        labelsLoading={issues.labelsLoading}
        onOpenChange={(open) =>
          setIssueModalState((prev) => ({ ...prev, open, ...(open ? {} : { draft: null }) }))
        }
        onSubmit={async ({ title, body, labels }) => {
          const gitTarget = activeGitTargetPathRef.current;
          if (!gitTarget) return;
          const editing = issueModalState.issue;
          const sourceMemoId = issueModalState.draft?.sourceMemoId ?? null;
          if (!editing) {
            try {
              const res = await apiFetch<{ issue?: GitHubIssue }>('/api/issues', {
                method: 'POST',
                body: JSON.stringify({
                  repoPath: gitTarget,
                  title,
                  body,
                  labels,
                }),
              });
              if (res.issue?.number) {
                issues.rememberDetail(gitTarget, res.issue.number, res.issue);
                issues.setSelectedDetail(res.issue);
                if (sourceMemoId) {
                  memos.linkIssue(sourceMemoId, {
                    number: res.issue.number,
                    repoPath: gitTarget,
                    remoteSlug: effectiveGitRef.current?.remoteSlug ?? null,
                    titleSnapshot: res.issue.title || title,
                  });
                }
              }
              await issues.refreshList(gitTarget, { force: true });
              showToast(
                res.issue?.number
                  ? sourceMemoId
                    ? `#${res.issue.number} 이슈를 등록하고 원본 메모에 연결했습니다.`
                    : `#${res.issue.number} 새 이슈를 등록했습니다.`
                  : '새 이슈를 등록했습니다.',
              );
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err), true);
              throw err;
            }
            return;
          }
          const prevLabels = (editing.labels || []).map((l) => l.name);
          await runIssueAction(
            editing.number,
            () =>
              apiFetch<{ issue: GitHubIssue }>('/api/issues', {
                method: 'PATCH',
                body: JSON.stringify({
                  repoPath: gitTarget,
                  number: editing.number,
                  title,
                  body,
                  addLabels: labels.filter((l) => !prevLabels.includes(l)),
                  removeLabels: prevLabels.filter((l) => !labels.includes(l)),
                }),
              }),
            `#${editing.number} 이슈를 수정했습니다.`,
            { rethrow: true },
          );
        }}
      />

      <CloseIssueModal
        open={closeModalState.open}
        issueNumber={closeModalState.issueNumber}
        onOpenChange={(open) => setCloseModalState((prev) => ({ ...prev, open }))}
        onSubmit={async ({ reason, comment }) => {
          const num = closeModalState.issueNumber;
          if (!activeGitTargetPathRef.current || !num) return;
          await runIssueAction(
            num,
            () =>
              apiFetch<{ issue: GitHubIssue }>('/api/issues/close', {
                method: 'POST',
                body: JSON.stringify({
                  repoPath: activeGitTargetPathRef.current,
                  number: num,
                  reason,
                  comment,
                }),
              }),
            `#${num} 이슈를 닫았습니다.`,
            { rethrow: true },
          );
        }}
      />

      <StashDialog
        open={stashDialogOpen}
        onOpenChange={setStashDialogOpen}
        repoPath={activeGitTargetPath}
        subRepos={subRepos}
        selectedSubRepoPath={activeSubRepo?.repoPath ?? null}
        onSelectSubRepo={handleSelectSubRepo}
        onMutated={(info) => {
          if (typeof info?.count === 'number') setStashCount(info.count);
          else void refreshStashCount(activeGitTargetPathRef.current);
          void target.refreshState(repoPathRef.current);
          void files.refresh(repoPathRef.current);
          if (activeGitTargetPathRef.current) {
            graph.invalidate(activeGitTargetPathRef.current);
          }
          if (info?.conflict) {
            setActiveTab('files');
          }
        }}
        onNotify={showToast}
      />

      <ChecksDialog
        open={checksDialogOpen}
        onOpenChange={setChecksDialogOpen}
        repoPath={activeGitTargetPath || repoPath}
        branch={effectiveGit?.branch ?? null}
        subRepos={subRepos}
        selectedSubRepoPath={activeSubRepo?.repoPath ?? null}
        onSelectSubRepo={handleSelectSubRepo}
        checks={checks.checks}
        runsByCheckId={checks.runsByCheckId}
        activeCheckId={checks.activeCheckId}
        isRunning={checks.isRunning}
        overallStatus={checks.overallStatus}
        loading={checks.loading}
        defaultDeliveryMode={aiDeliveryMode}
        onRunCheck={checks.runCheck}
        onRunAll={checks.runAll}
        onCancel={checks.cancel}
        onRefresh={() => void checks.refresh()}
        onNotify={showToast}
      />

      <WorkspacePresetDialog
        open={presetDialogOpen}
        onOpenChange={setPresetDialogOpen}
        repoPath={repoPath}
        isGitRepo={Boolean(git?.isGitRepo)}
        isMultiRepo={Boolean(git?.isMultiRepo)}
        presetRecord={workspacePreset}
        currentView={{
          activeTab,
          changeScope,
          hideTests,
          aiDeliveryMode,
        }}
        onSaved={handlePresetChanged}
        onReset={handlePresetChanged}
        onNotify={showToast}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        repoPath={repoPath}
        gitRepoPath={activeGitTargetPath}
        isGitRepo={Boolean(effectiveGit?.isGitRepo)}
        canJumpToIssue={canJumpToIssue}
        includeIgnored={files.includeIgnored}
        changedFiles={fileTree?.changedFiles || []}
        recentFiles={recentFiles}
        issues={issues.issues}
        issuesLoaded={issuesLoaded}
        memos={memos.notes}
        onEnsureIssuesLoaded={() => {
          if (activeGitTargetPathRef.current && targetHasIssues()) {
            issues.ensureLoaded(activeGitTargetPathRef.current);
          }
        }}
        commits={gitGraph?.commits || []}
        quickActions={quickActions}
        onSelectFile={(path, line) => {
          setActiveTab('files');
          openFileReqSeqRef.current += 1;
          setFileOpenRequest({
            path,
            line,
            viewMode: line ? 'code' : undefined,
            seq: openFileReqSeqRef.current,
          });
        }}
        onSelectIssue={(num) => void openIssueDetail(num)}
        onSelectMemo={(memoId) => openMemoById(memoId)}
        onSelectCommit={(sha) => jumpToCommit(sha)}
      />
    </div>
  );
}

function LazyPaneFallback() {
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-xs text-[var(--ui-muted)]">
      불러오는 중…
    </div>
  );
}
