import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronsDownUp,
  Eye,
  EyeOff,
  FilePlus2,
  FlaskConical,
  FlaskConicalOff,
  Folder,
  FolderPlus,
  GitCommitHorizontal,
  GitCompare,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { dispatchPromptOrAttach, type PromptDeliveryMode } from '@/lib/notify';
import { apiFetch, isMcpAppMode } from '@/lib/sidecar';
import { useDismiss } from '@/lib/use-dismiss';
import { useScrollMemory } from '@/lib/use-scroll-memory';
import type {
  BranchChangesResponse,
  ChangedFileSummary,
  ChangeScope,
  DiffBundleResponse,
  FileCreateResponse,
  FileOpenRequest,
  FileSearchResponse,
  FileSearchResult,
  FileTreeResponse,
  MemoNote,
} from '@/types';
import { buildDiffActionAttachment } from '../../../../../src/chat-context.mjs';
import { buildCommitDraftPrompt, buildDiffReviewPrompt } from '../../../../../src/diff-bundle.mjs';
import {
  isTestPath,
  partitionSearchResults,
  summarizeChangedFiles,
} from '../../../../../src/file-changes.mjs';
import { findMemosForFile } from '../../../../../src/memo-links.mjs';
import { FileCompareView } from './file-explorer/FileCompareView';
import {
  type ContextMenuState,
  type ContextMenuTarget,
  FileContextMenu,
} from './file-explorer/FileContextMenu';
import { FileDetailView, type ViewMode } from './file-explorer/FileDetailView';
import { ChangedFileRow, SearchResultRow } from './file-explorer/FileListRows';
import { FileTreeNodes } from './file-explorer/FileTreeNodes';
import {
  NewEntryDialog,
  type NewEntryKind,
  type NewEntryRequest,
} from './file-explorer/NewEntryDialog';
import { useDirectoryTree } from './file-explorer/useDirectoryTree';
import { useTreeSelection } from './file-explorer/useTreeSelection';
import { getAncestorDirPaths, STATUS_SUMMARY_COLOR_CLASSES } from './file-explorer/utils';

interface FileExplorerTabProps {
  repoPath: string | null;
  treeData: FileTreeResponse | null;
  loading: boolean;
  includeIgnored: boolean;
  isActive?: boolean;
  stashCount?: number;
  gitBranch?: string | null;
  canJumpToIssue?: boolean;
  openFileRequest?: FileOpenRequest | null;
  changeScope: ChangeScope;
  hideTests: boolean;
  aiDeliveryMode: PromptDeliveryMode;
  branchPresetRev?: number;
  onChangeScope: (next: ChangeScope) => void;
  onToggleHideTests: () => void;
  onChangeAiDeliveryMode: (next: PromptDeliveryMode) => void;
  memos?: MemoNote[];
  onActiveFileChange?: (relPath: string | null) => void;
  onOpenMemo?: (memoId: string) => void;
  onCreateMemoForFile?: (filePath: string) => void;
  onLinkExistingMemoToFile?: (memoId: string, filePath: string) => void;
  onUnlinkMemoFromFile?: (memoId: string, filePath: string) => void;
  onFileOpened?: (path: string) => void;
  onJumpToIssue?: (issueNumber: number, targetSubRepoPath?: string | null) => void;
  onJumpToCommit?: (sha: string, targetSubRepoPath?: string | null) => void;
  onOpenStashDialog?: () => void;
  onToggleIncludeIgnored: () => void;
  onRefreshTree: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

interface OpenFileState {
  kind: 'file';
  path: string;
  initialViewMode?: ViewMode;
  initialLine?: number | null;
  /** Diff against this commit instead of HEAD (opened from the "PR 전체" list). */
  diffBase?: string | null;
  /** Bumped on every open so reopening a file starts a fresh detail view. */
  seq: number;
}

/** Two files from the tree, diffed against each other. */
interface CompareState {
  kind: 'compare';
  left: string;
  right: string;
  seq: number;
}

const DELIVERY_MODE_OPTIONS: Array<{
  value: PromptDeliveryMode;
  shortLabel: string;
  label: string;
}> = [
  { value: 'chat', shortLabel: '채팅 요청', label: '현재 채팅에 바로 요청' },
  { value: 'attach', shortLabel: '알약 첨부', label: '컨텍스트 알약으로 첨부' },
  { value: 'new-chat', shortLabel: '새 대화', label: '새 대화로 요청' },
];

/** File tab: changed files, the workspace tree and search; opening a file shows FileDetailView. */
export function FileExplorerTab({
  repoPath,
  treeData,
  loading,
  includeIgnored,
  isActive = true,
  stashCount = 0,
  gitBranch = null,
  canJumpToIssue = false,
  openFileRequest = null,
  changeScope,
  hideTests,
  aiDeliveryMode,
  branchPresetRev = 0,
  onChangeScope,
  onToggleHideTests,
  onChangeAiDeliveryMode,
  memos = [],
  onActiveFileChange,
  onOpenMemo,
  onCreateMemoForFile,
  onLinkExistingMemoToFile,
  onUnlinkMemoFromFile,
  onFileOpened,
  onJumpToIssue,
  onJumpToCommit,
  onOpenStashDialog,
  onToggleIncludeIgnored,
  onRefreshTree,
  onNotify,
}: FileExplorerTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [changedRepoFilter, setChangedRepoFilter] = useState<string | null>(null);
  const [changedSectionOpen, setChangedSectionOpen] = useState(true);
  const [allFilesSectionOpen, setAllFilesSectionOpen] = useState(true);
  const [highlightedTreePath, setHighlightedTreePath] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [openFileState, setOpenFileState] = useState<OpenFileState | CompareState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [branchChanges, setBranchChanges] = useState<BranchChangesResponse | null>(null);
  const [branchLoading, setBranchLoading] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [newEntry, setNewEntry] = useState<NewEntryRequest | null>(null);
  const [aiActionLoading, setAiActionLoading] = useState<'commit-draft' | 'review' | null>(null);
  const [aiDiffScope, setAiDiffScope] = useState<'staged' | 'working'>('staged');
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);

  const deliveryMenuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(deliveryMenuOpen, deliveryMenuRef, () => setDeliveryMenuOpen(false));

  const dirRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const fileRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const searchReqIdRef = useRef(0);
  const openSeqRef = useRef(0);
  const branchReqIdRef = useRef(0);
  const lastOpenFileReqSeqRef = useRef<number>(-1);
  const pendingRevealDirRef = useRef<string | null>(null);
  const pendingRevealFileRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const tree = useDirectoryTree({ repoPath, includeIgnored, treeData, onNotify });
  const { expandToPaths } = tree;
  const mcpMode = isMcpAppMode();
  const rootPath = (treeData?.rootPath || repoPath || '').replace(/\/+$/, '');
  // The list stays mounted (hidden) while a file is open, and comes back where it was.
  const listVisible = isActive && !openFileState;
  const listScroll = useScrollMemory(`files:${repoPath ?? ''}`, listVisible);
  const changedListScroll = useScrollMemory<HTMLUListElement>(
    `changed:${repoPath ?? ''}:${changeScope}`,
    listVisible,
  );

  // Reset the list and close any open file when the workspace changes
  useEffect(() => {
    setOpenFileState(null);
    setContextMenu(null);
    setChangedRepoFilter(null);
    setChangedSectionOpen(true);
    setAllFilesSectionOpen(true);
    setHighlightedTreePath(null);
    setBranchChanges(null);
    setBranchError(null);
    setNewEntry(null);
    pendingRevealDirRef.current = null;
    pendingRevealFileRef.current = null;
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, [repoPath]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Branch changes are fetched while "PR 전체" is shown, and again whenever the tree reloads
  // or workspace branch rules change.
  useEffect(() => {
    if (!repoPath || changeScope !== 'pr') {
      branchReqIdRef.current += 1;
      setBranchLoading(false);
      return;
    }
    const reqId = ++branchReqIdRef.current;
    setBranchLoading(true);
    void (async () => {
      try {
        const qs = new URLSearchParams({ repoPath });
        const data = await apiFetch<BranchChangesResponse>(
          `/api/git/branch-changes?${qs.toString()}`,
        );
        if (reqId !== branchReqIdRef.current) return;
        setBranchChanges(data);
        setBranchError(null);
      } catch (err) {
        if (reqId !== branchReqIdRef.current) return;
        setBranchError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === branchReqIdRef.current) setBranchLoading(false);
      }
    })();
  }, [repoPath, changeScope, treeData, branchPresetRev]);

  const branchFiles = branchChanges?.files;
  const branchDiffBases = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of branchFiles || []) {
      if (item.diffBase) map.set(item.path, item.diffBase);
    }
    return map;
  }, [branchFiles]);

  const openFile = useCallback(
    (path: string, initialViewMode?: ViewMode, initialLine?: number | null) => {
      openSeqRef.current += 1;
      setContextMenu(null);
      // In "PR 전체" a file's diff covers the whole branch, not only uncommitted edits.
      const diffBase = changeScope === 'pr' ? branchDiffBases.get(path) : undefined;
      onFileOpened?.(path);
      setOpenFileState({
        kind: 'file',
        path,
        initialViewMode,
        initialLine: initialLine ?? null,
        diffBase,
        seq: openSeqRef.current,
      });
    },
    [changeScope, branchDiffBases, onFileOpened],
  );

  // Open a file requested externally (e.g. from the command palette).
  useEffect(() => {
    if (!openFileRequest || openFileRequest.seq === lastOpenFileReqSeqRef.current) return;
    lastOpenFileReqSeqRef.current = openFileRequest.seq;
    openFile(openFileRequest.path, openFileRequest.viewMode, openFileRequest.line ?? null);
  }, [openFileRequest, openFile]);

  const openCompare = useCallback((left: string, right: string) => {
    openSeqRef.current += 1;
    setContextMenu(null);
    setOpenFileState({ kind: 'compare', left, right, seq: openSeqRef.current });
  }, []);

  const selectChangeScope = useCallback(
    (next: ChangeScope) => {
      onChangeScope(next);
      setChangedRepoFilter(null);
      setChangedSectionOpen(true);
    },
    [onChangeScope],
  );

  const toggleHideTests = useCallback(() => {
    onToggleHideTests();
  }, [onToggleHideTests]);

  const trimmedSearch = searchQuery.trim();
  const isServerSearchActive = trimmedSearch.length > 0;
  const workingChangedFiles = useMemo(() => treeData?.changedFiles || [], [treeData]);
  const conflictFiles = useMemo(
    () => workingChangedFiles.filter((f) => f.status === 'U'),
    [workingChangedFiles],
  );
  const conflictOpLabel =
    treeData?.gitOperation === 'merge'
      ? 'Merge 충돌'
      : treeData?.gitOperation === 'rebase'
        ? 'Rebase 충돌'
        : treeData?.gitOperation === 'cherry-pick'
          ? 'Cherry-pick 충돌'
          : treeData?.gitOperation === 'revert'
            ? 'Revert 충돌'
            : '충돌 발생';

  const requestConflictHelp = useCallback(async () => {
    if (conflictFiles.length === 0) return;
    const fullLines = conflictFiles.map((f) => {
      const fullPath = rootPath ? `${rootPath}/${f.path}` : f.path;
      return `- \`${fullPath}\``;
    });
    const prompt = [
      `현재 저장소에서 **${conflictOpLabel}**이 발생했습니다. 아래 충돌 파일들을 확인하고 안전하게 충돌을 해결해 주세요.`,
      gitBranch ? `- 브랜치: \`${gitBranch}\`` : '',
      `- 충돌 파일 (${conflictFiles.length}개):`,
      ...fullLines,
      '',
      '각 파일의 `<<<<<<<`, `=======`, `>>>>>>>` 마커와 양쪽 변경 의도를 파악해 병합안을 제안하거나 바로 정리해 주세요.',
    ]
      .filter(Boolean)
      .join('\n');
    const attachment = buildDiffActionAttachment({
      kind: 'conflict-help',
      fileCount: conflictFiles.length,
      prompt,
    });
    await dispatchPromptOrAttach({
      delivery: aiDeliveryMode,
      prompt,
      attachment,
      label: attachment.label || `충돌 해결 · 파일 ${conflictFiles.length}개`,
      onNotify,
    });
  }, [conflictFiles, rootPath, conflictOpLabel, gitBranch, aiDeliveryMode, onNotify]);

  const scopeFiles = useMemo<ChangedFileSummary[]>(
    () => (changeScope === 'pr' ? branchFiles || [] : workingChangedFiles),
    [changeScope, branchFiles, workingChangedFiles],
  );
  const hiddenTestCount = useMemo(
    () => (hideTests ? scopeFiles.filter((item) => isTestPath(item.path)).length : 0),
    [scopeFiles, hideTests],
  );
  const changedFiles = useMemo(
    () => (hideTests ? scopeFiles.filter((item) => !isTestPath(item.path)) : scopeFiles),
    [scopeFiles, hideTests],
  );
  const showChangedSection = changeScope === 'pr' || scopeFiles.length > 0;
  const prBases = branchChanges?.bases || [];
  const prBaseLabel = (() => {
    const usable = prBases.filter((b) => b.baseRef && !b.error);
    if (usable.length === 0) return null;
    const refs = Array.from(new Set(usable.map((b) => b.baseRef)));
    const commits = usable.reduce((sum, b) => sum + (b.commitCount || 0), 0);
    const hasPreset = usable.some((b) => b.baseRefSource === 'preset');
    const hasFallback = usable.some((b) => b.presetFallback);
    const hint = hasFallback ? ' (지정 브랜치 없음 → 자동 탐지)' : hasPreset ? ' (프리셋)' : '';
    return `${refs.length === 1 ? refs[0] : '각 레포 기본 브랜치'} 기준${hint} · 커밋 ${commits}개 + 작업 중`;
  })();
  const prBaseMissing =
    Boolean(branchChanges) && prBases.length > 0 && prBases.every((b) => b.error);

  const treeSelection = useTreeSelection({
    roots: treeData?.tree,
    tree,
    enabled: !isServerSearchActive && (allFilesSectionOpen || !showChangedSection),
    escapeEnabled: listVisible && !contextMenu && !newEntry,
    resetKey: repoPath,
  });

  const changedSubRepoGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of changedFiles) {
      if (item.subRepo) {
        counts.set(item.subRepo, (counts.get(item.subRepo) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([subRepo, count]) => ({ subRepo, count }));
  }, [changedFiles]);

  const activeChangedRepoFilter =
    changedRepoFilter && changedSubRepoGroups.some((g) => g.subRepo === changedRepoFilter)
      ? changedRepoFilter
      : null;

  const visibleChangedFiles = useMemo(
    () =>
      activeChangedRepoFilter
        ? changedFiles.filter((item) => item.subRepo === activeChangedRepoFilter)
        : changedFiles,
    [changedFiles, activeChangedRepoFilter],
  );

  const changedSummary = useMemo(
    () => summarizeChangedFiles(visibleChangedFiles),
    [visibleChangedFiles],
  );

  const stagedVisibleCount = changedSummary.stagedCount;
  const hasBothStagedAndUnstaged =
    changeScope === 'working' &&
    stagedVisibleCount > 0 &&
    visibleChangedFiles.some((f) => f.unstaged || f.status === '?');

  const selectAiDeliveryMode = useCallback(
    (next: PromptDeliveryMode) => {
      onChangeAiDeliveryMode(next);
      setDeliveryMenuOpen(false);
    },
    [onChangeAiDeliveryMode],
  );

  const runChangedFilesAiAction = useCallback(
    async (kind: 'commit-draft' | 'review') => {
      if (!repoPath || aiActionLoading) return;
      setAiActionLoading(kind);
      try {
        const mode =
          changeScope === 'pr' ? 'branch' : hasBothStagedAndUnstaged ? aiDiffScope : 'auto';
        const qs = new URLSearchParams({
          repoPath,
          mode,
          excludeTests: hideTests ? '1' : '0',
        });
        if (activeChangedRepoFilter) qs.set('subRepo', activeChangedRepoFilter);
        const bundle = await apiFetch<DiffBundleResponse>(`/api/git/diff-bundle?${qs.toString()}`);
        if (!bundle.files || bundle.files.length === 0) {
          onNotify('분석할 변경 파일이 없습니다.', true);
          return;
        }
        const prompt =
          kind === 'commit-draft' ? buildCommitDraftPrompt(bundle) : buildDiffReviewPrompt(bundle);
        const attachment = buildDiffActionAttachment({ kind, bundle, prompt });
        await dispatchPromptOrAttach({
          delivery: aiDeliveryMode,
          prompt,
          attachment,
          label: attachment.label || (kind === 'commit-draft' ? '커밋 초안' : 'AI 리뷰'),
          onNotify,
        });
      } catch (err) {
        onNotify(
          `${kind === 'commit-draft' ? '커밋 초안' : 'AI 리뷰'} 준비 실패: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      } finally {
        setAiActionLoading(null);
      }
    },
    [
      repoPath,
      aiActionLoading,
      changeScope,
      hasBothStagedAndUnstaged,
      aiDiffScope,
      hideTests,
      activeChangedRepoFilter,
      aiDeliveryMode,
      onNotify,
    ],
  );

  const searchPartition = useMemo(
    () => partitionSearchResults(searchResults, changedFiles, searchQuery),
    [searchResults, changedFiles, searchQuery],
  );

  // Debounced server-side BFS search across entire workspace when searching tree
  useEffect(() => {
    if (!repoPath || !trimmedSearch) {
      searchReqIdRef.current += 1;
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError(null);
      setSearchTruncated(false);
      return;
    }

    const reqId = ++searchReqIdRef.current;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    setSearchLoading(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams({
          repoPath,
          q: trimmedSearch,
          includeIgnored: includeIgnored ? '1' : '0',
          limit: '100',
        });
        const data = await apiFetch<FileSearchResponse>(
          `/api/files/search?${qs.toString()}`,
          controller ? { signal: controller.signal } : {},
        );
        if (reqId !== searchReqIdRef.current) return;
        setSearchResults(data.results || []);
        setSearchTruncated(Boolean(data.truncated));
        setSearchError(null);
      } catch (err) {
        if (reqId !== searchReqIdRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setSearchResults([]);
        setSearchTruncated(false);
        setSearchError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === searchReqIdRef.current) {
          setSearchLoading(false);
        }
      }
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [repoPath, includeIgnored, trimmedSearch]);

  const revealDirInTree = useCallback(
    async (dirPath: string) => {
      pendingRevealDirRef.current = dirPath;
      pendingRevealFileRef.current = null;
      setSearchQuery('');
      setAllFilesSectionOpen(true);
      await expandToPaths(getAncestorDirPaths(dirPath, true));
    },
    [expandToPaths],
  );

  const revealFileInTree = useCallback(
    async (filePath: string) => {
      pendingRevealFileRef.current = filePath;
      pendingRevealDirRef.current = null;
      setSearchQuery('');
      setAllFilesSectionOpen(true);
      await expandToPaths(getAncestorDirPaths(filePath, false));
    },
    [expandToPaths],
  );

  // Scroll revealed directory into view after leaving search results
  useEffect(() => {
    const target = pendingRevealDirRef.current;
    if (!target || isServerSearchActive || !allFilesSectionOpen) return;
    const el = dirRefs.current.get(target);
    if (el) {
      pendingRevealDirRef.current = null;
      requestAnimationFrame(() => {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
  }, [tree.expandedDirs, tree.loadedChildren, isServerSearchActive, allFilesSectionOpen]);

  // Scroll revealed file into view and highlight temporarily
  useEffect(() => {
    const target = pendingRevealFileRef.current;
    if (!target || isServerSearchActive || !allFilesSectionOpen) return;
    const el = fileRefs.current.get(target);
    if (el) {
      pendingRevealFileRef.current = null;
      requestAnimationFrame(() => {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      setHighlightedTreePath(target);
      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedTreePath((curr) => (curr === target ? null : curr));
        highlightTimerRef.current = null;
      }, 1800);
    }
  }, [tree.expandedDirs, tree.loadedChildren, isServerSearchActive, allFilesSectionOpen]);

  const openContextMenu = useCallback((ev: ReactMouseEvent, target: ContextMenuTarget) => {
    ev.preventDefault();
    ev.stopPropagation();
    setContextMenu({ ...target, x: ev.clientX, y: ev.clientY });
  }, []);

  const openContextMenuFromButton = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, target: ContextMenuTarget) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rect = ev.currentTarget.getBoundingClientRect();
      setContextMenu({ ...target, x: rect.right, y: rect.bottom + 4 });
    },
    [],
  );

  // Right-clicking a selected tree row acts on the whole selection; any other row
  // replaces the selection with just itself.
  const {
    selected: treeSelected,
    clear: clearTreeSelection,
    selectedTargets: treeSelectedTargets,
  } = treeSelection;
  const openTreeContextMenu = useCallback(
    (ev: ReactMouseEvent, target: ContextMenuTarget) => {
      ev.preventDefault();
      ev.stopPropagation();
      const inSelection = treeSelected.has(target.path);
      if (!inSelection) clearTreeSelection();
      const selection = inSelection && treeSelected.size > 1 ? treeSelectedTargets() : undefined;
      setContextMenu({ ...target, x: ev.clientX, y: ev.clientY, selection });
    },
    [treeSelected, clearTreeSelection, treeSelectedTargets],
  );

  const openTreeActionMenuFromButton = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, target: ContextMenuTarget) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rect = ev.currentTarget.getBoundingClientRect();
      const inSelection = treeSelected.has(target.path);
      if (!inSelection) clearTreeSelection();
      const selection = inSelection && treeSelected.size > 1 ? treeSelectedTargets() : undefined;
      setContextMenu({ ...target, x: rect.right, y: rect.bottom + 4, selection });
    },
    [treeSelected, clearTreeSelection, treeSelectedTargets],
  );

  const startNewEntry = useCallback((kind: NewEntryKind, parentDir: string) => {
    setContextMenu(null);
    setNewEntry({ kind, parentDir });
  }, []);

  const createEntry = useCallback(
    async (kind: NewEntryKind, relPath: string) => {
      if (!repoPath) return;
      const data = await apiFetch<FileCreateResponse>('/api/files/create', {
        method: 'POST',
        body: JSON.stringify({ repoPath, path: relPath, type: kind }),
      });
      onRefreshTree();
      if (kind === 'file') {
        onNotify(`새 파일을 만들었어요: ${data.path}`);
        openFile(data.path, 'code');
      } else {
        onNotify(`새 폴더를 만들었어요: ${data.path}`);
        void revealDirInTree(data.path);
      }
    },
    [repoPath, onRefreshTree, onNotify, openFile, revealDirInTree],
  );

  // Track currently open file path for MemoTab quick-link suggestions
  useEffect(() => {
    onActiveFileChange?.(openFileState?.kind === 'file' ? openFileState.path : null);
  }, [openFileState, onActiveFileChange]);

  const activeFileLinkedMemos = useMemo(() => {
    if (!repoPath || openFileState?.kind !== 'file') return [];
    return findMemosForFile(memos, { repoPath, filePath: openFileState.path });
  }, [memos, repoPath, openFileState]);

  if (!repoPath) {
    return (
      <div className="p-4">
        <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
          Antigravity에서 프로젝트를 열면 워크스페이스 파일 트리와 변경 상태를 표시합니다.
        </div>
      </div>
    );
  }

  const detailView = !openFileState ? null : openFileState.kind === 'compare' ? (
    <FileCompareView
      key={`compare:${openFileState.seq}`}
      repoPath={repoPath}
      left={openFileState.left}
      right={openFileState.right}
      onBack={() => setOpenFileState(null)}
      onNotify={onNotify}
    />
  ) : (
    <FileDetailView
      key={`${openFileState.path}:${openFileState.seq}`}
      repoPath={repoPath}
      rootPath={rootPath}
      filePath={openFileState.path}
      initialViewMode={openFileState.initialViewMode}
      initialLine={openFileState.initialLine}
      diffBase={openFileState.diffBase}
      isActive={isActive}
      mcpMode={mcpMode}
      defaultDeliveryMode={aiDeliveryMode}
      canJumpToIssue={canJumpToIssue}
      linkedMemos={activeFileLinkedMemos}
      allMemos={memos}
      onOpenMemo={onOpenMemo}
      onCreateLinkedMemo={onCreateMemoForFile}
      onLinkExistingMemo={onLinkExistingMemoToFile}
      onUnlinkMemo={onUnlinkMemoFromFile}
      onJumpToIssue={onJumpToIssue}
      onJumpToCommit={onJumpToCommit}
      onBack={() => setOpenFileState(null)}
      onNotify={onNotify}
    />
  );

  return (
    <>
      {detailView}
      <div
        className={openFileState ? 'hidden' : 'flex h-full min-h-0 flex-col'}
        aria-hidden={openFileState ? true : undefined}
      >
        {/* Toolbar */}
        <div className="shrink-0 space-y-2 border-b border-[var(--ui-border)] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <div
                role="group"
                aria-label="변경 파일 범위"
                className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5"
              >
                {(
                  [
                    { value: 'working', label: '작업 중', title: '아직 커밋하지 않은 변경' },
                    {
                      value: 'pr',
                      label: 'PR 전체',
                      title:
                        '이 브랜치가 기본 브랜치에서 갈라진 뒤 바뀐 파일 전체 (커밋 + 작업 중)',
                    },
                  ] as const
                ).map((opt) => {
                  const selected = changeScope === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      title={opt.title}
                      onClick={() => selectChangeScope(opt.value)}
                      className={`flex h-6 items-center gap-1 rounded px-2 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-primary)] ${
                        selected
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {opt.value === 'pr' ? <GitPullRequest className="h-3 w-3" /> : null}
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <Button
                type="button"
                variant={hideTests ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={hideTests}
                onClick={toggleHideTests}
                title="변경된 파일 목록에서 테스트 파일(tests/, __tests__/, *.test.*, *.spec.* 등) 숨기기"
              >
                {hideTests ? (
                  <FlaskConicalOff className="h-3.5 w-3.5" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5" />
                )}
                테스트 제외
              </Button>
            </div>

            <div className="flex items-center gap-1">
              {!isServerSearchActive && allFilesSectionOpen && tree.expandedDirs.size > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={tree.collapseAll}
                  title="열린 폴더 모두 접기"
                  aria-label="열린 폴더 모두 접기"
                >
                  <ChevronsDownUp className="h-3.5 w-3.5" />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => startNewEntry('file', '')}
                title="새 파일 (폴더 안에 만들려면 폴더를 우클릭)"
                aria-label="새 파일"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => startNewEntry('dir', '')}
                title="새 폴더 (폴더 안에 만들려면 폴더를 우클릭)"
                aria-label="새 폴더"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </Button>
              {onOpenStashDialog && (treeData?.isGitRepo || treeData?.isMultiRepo) ? (
                <Button
                  type="button"
                  variant={stashCount > 0 ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={onOpenStashDialog}
                  title="Git 스태시(Stash) 보관·적용·삭제"
                  aria-label="스태시 관리"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Stash
                  {stashCount > 0 ? (
                    <span className="font-mono-code tabular text-[10.5px] text-[var(--ui-primary)]">
                      {stashCount}
                    </span>
                  ) : null}
                </Button>
              ) : null}
              <Button
                type="button"
                variant={includeIgnored ? 'secondary' : 'ghost'}
                size="sm"
                onClick={onToggleIncludeIgnored}
                title="node_modules, dist 등 숨김/무시 폴더 포함 여부 전환"
              >
                {includeIgnored ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
                숨김폴더
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onRefreshTree}
                disabled={loading}
                title="파일 트리 새로고침"
                aria-label="파일 트리 새로고침"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ui-muted)]" />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="파일명 또는 경로 검색…"
              aria-label="파일 검색"
              className="pl-8"
            />
          </div>
        </div>

        {/* Conflict Banner */}
        {conflictFiles.length > 0 ? (
          <div
            role="alert"
            className="shrink-0 space-y-1.5 border-b border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_8%,transparent)] px-3.5 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ui-bad)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {conflictOpLabel} ({conflictFiles.length}개 파일)
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void requestConflictHelp()}
                className="h-6 border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] px-2 text-[11px] text-[var(--ui-bad)] hover:bg-[color-mix(in_srgb,var(--ui-bad)_14%,transparent)]"
              >
                <Sparkles className="h-3 w-3" />
                AI 충돌 해결 요청
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {conflictFiles.map((f) => {
                const name = f.path.split('/').pop() || f.path;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => openFile(f.path, 'code')}
                    title={`${f.path} 열기`}
                    className="font-mono-code max-w-[200px] truncate rounded border border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[var(--ui-card)] px-1.5 py-0.5 text-[10.5px] text-[var(--ui-bad)] transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* File Tree / Search Results */}
        <div
          ref={listScroll.ref}
          onScroll={() => {
            listScroll.onScroll();
            if (contextMenu) setContextMenu(null);
          }}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {isServerSearchActive ? (
            searchLoading &&
            searchPartition.matchedChanged.length === 0 &&
            searchPartition.otherResults.length === 0 ? (
              <div className="flex items-center justify-center gap-2 p-6 text-xs text-[var(--ui-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>전체 워크스페이스에서 검색 중…</span>
              </div>
            ) : searchError && searchPartition.matchedChanged.length === 0 ? (
              <div className="p-4">
                <div className="rounded-md border border-dashed border-[var(--ui-bad)] p-5 text-center text-xs text-[var(--ui-bad)]">
                  검색 실패: {searchError}
                </div>
              </div>
            ) : searchPartition.matchedChanged.length === 0 &&
              searchPartition.otherResults.length === 0 ? (
              <div className="p-4">
                <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                  검색 조건과 일치하는 파일 또는 폴더가 없습니다.
                </div>
              </div>
            ) : (
              <div>
                {searchLoading ? (
                  <div className="flex items-center gap-1.5 border-b border-[var(--ui-border)] px-3.5 py-1.5 text-[11px] text-[var(--ui-muted)]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>검색 결과 갱신 중…</span>
                  </div>
                ) : null}
                {searchError ? (
                  <div className="border-b border-[var(--ui-border)] bg-[color-mix(in_srgb,var(--ui-bad)_8%,transparent)] px-3.5 py-1.5 text-[11px] text-[var(--ui-bad)]">
                    전체 검색 오류: {searchError}
                  </div>
                ) : null}
                {searchPartition.matchedChanged.length > 0 ? (
                  <section aria-label="검색된 변경 파일">
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-[var(--ui-fg)]">
                        <GitCompare className="h-3.5 w-3.5 text-[var(--ui-changed)]" />
                        <span>변경된 파일</span>
                        <span className="font-mono-code tabular rounded bg-[color-mix(in_srgb,var(--ui-changed)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--ui-changed)]">
                          {searchPartition.matchedChanged.length}
                        </span>
                      </span>
                    </div>
                    <ul className="divide-y divide-[var(--ui-border)] border-b border-[var(--ui-border-strong)] bg-[color-mix(in_srgb,var(--ui-changed)_4%,transparent)]">
                      {searchPartition.matchedChanged.map((item) => (
                        <ChangedFileRow
                          key={item.path}
                          item={item}
                          compact
                          onOpen={openFile}
                          onContextMenu={openContextMenu}
                          onActionMenu={openContextMenuFromButton}
                        />
                      ))}
                    </ul>
                  </section>
                ) : null}
                {searchPartition.otherResults.length > 0 ? (
                  <section aria-label="전체 검색 결과">
                    {searchPartition.matchedChanged.length > 0 ? (
                      <div className="flex items-center gap-1.5 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs font-medium text-[var(--ui-muted)]">
                        <Folder className="h-3.5 w-3.5" />
                        <span>전체 검색 결과</span>
                      </div>
                    ) : null}
                    <ul className="divide-y divide-[var(--ui-border)]">
                      {searchPartition.otherResults.map((item) => (
                        <SearchResultRow
                          key={`${item.type}:${item.path}`}
                          item={item}
                          onOpen={openFile}
                          onRevealDir={(path) => void revealDirInTree(path)}
                          onContextMenu={openContextMenu}
                          onActionMenu={openContextMenuFromButton}
                        />
                      ))}
                    </ul>
                  </section>
                ) : null}
                {searchTruncated ? (
                  <div className="px-3.5 py-2 text-[11px] text-[var(--ui-muted)]">
                    검색 결과가 많아 상위 항목만 표시되었습니다. 검색어를 더 구체적으로 입력해
                    보세요.
                  </div>
                ) : null}
              </div>
            )
          ) : loading && !treeData ? (
            <div className="flex items-center justify-center gap-2 p-6 text-xs text-[var(--ui-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>파일 목록을 불러오는 중…</span>
            </div>
          ) : !treeData || (treeData.tree.length === 0 && !showChangedSection) ? (
            <div className="p-4">
              <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                표시할 파일이 없습니다.
              </div>
            </div>
          ) : showChangedSection ? (
            <div>
              <section
                aria-label={changeScope === 'pr' ? 'PR 변경 파일' : '변경된 파일'}
                className="border-b border-[var(--ui-border-strong)]"
              >
                <button
                  type="button"
                  aria-expanded={changedSectionOpen}
                  onClick={() => setChangedSectionOpen((prev) => !prev)}
                  className="sticky top-0 z-10 flex w-full items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-section-hover)] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--ui-fg)]">
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)] motion-safe:transition-transform ${
                        changedSectionOpen ? '' : '-rotate-90'
                      }`}
                    />
                    {changeScope === 'pr' ? (
                      <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-[var(--ui-changed)]" />
                    ) : (
                      <GitCompare className="h-3.5 w-3.5 shrink-0 text-[var(--ui-changed)]" />
                    )}
                    <span className="truncate">
                      {changeScope === 'pr' ? 'PR 변경 파일' : '변경된 파일'}
                    </span>
                    <span className="font-mono-code tabular rounded bg-[color-mix(in_srgb,var(--ui-changed)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--ui-changed)]">
                      {changedFiles.length}
                    </span>
                    {changeScope === 'pr' && branchLoading ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--ui-muted)]" />
                    ) : null}
                  </span>
                  {changedSummary.counts.length > 0 ? (
                    <span className="font-mono-code tabular flex shrink-0 items-center gap-1.5 text-[10.5px]">
                      {changedSummary.counts.map((c) => (
                        <span key={c.status} className={STATUS_SUMMARY_COLOR_CLASSES[c.status]}>
                          {c.label} {c.count}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </button>
                {changedSectionOpen ? (
                  <div>
                    {(changeScope === 'pr' && (prBaseLabel || branchError || prBaseMissing)) ||
                    hiddenTestCount > 0 ? (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1 text-[11px] text-[var(--ui-muted)]">
                        {changeScope === 'pr' && branchError ? (
                          <span className="text-[var(--ui-bad)]">
                            브랜치 변경 조회 실패: {branchError}
                          </span>
                        ) : changeScope === 'pr' && prBaseMissing ? (
                          <span>비교할 기본 브랜치(main/master)를 찾지 못했어요.</span>
                        ) : changeScope === 'pr' && prBaseLabel ? (
                          <span className="font-mono-code truncate">{prBaseLabel}</span>
                        ) : null}
                        {hiddenTestCount > 0 ? (
                          <span className="ml-auto flex items-center gap-1">
                            <FlaskConicalOff className="h-3 w-3" />
                            테스트 {hiddenTestCount}개 숨김
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {changedSubRepoGroups.length >= 2 ? (
                      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setChangedRepoFilter(null)}
                          className={`rounded px-1.5 py-0.5 transition-colors cursor-pointer ${
                            activeChangedRepoFilter === null
                              ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                              : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                          }`}
                        >
                          전체 {changedFiles.length}
                        </button>
                        {changedSubRepoGroups.map((grp) => {
                          const selected = activeChangedRepoFilter === grp.subRepo;
                          return (
                            <button
                              key={grp.subRepo}
                              type="button"
                              onClick={() => setChangedRepoFilter(selected ? null : grp.subRepo)}
                              className={`font-mono-code rounded px-1.5 py-0.5 transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                                  : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                              }`}
                            >
                              {grp.subRepo} {grp.count}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    {visibleChangedFiles.length > 0 &&
                    (treeData?.isGitRepo || treeData?.isMultiRepo) ? (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={aiActionLoading !== null}
                            onClick={() => void runChangedFilesAiAction('commit-draft')}
                            className="h-6 px-2 text-[11px]"
                            title="저장소 규칙에 맞는 한국어 커밋 메시지 초안을 요청합니다"
                          >
                            {aiActionLoading === 'commit-draft' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <GitCommitHorizontal className="h-3 w-3 text-[var(--ui-primary)]" />
                            )}
                            커밋 초안
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={aiActionLoading !== null}
                            onClick={() => void runChangedFilesAiAction('review')}
                            className="h-6 px-2 text-[11px]"
                            title="변경된 파일 기준으로 AI 코드 리뷰를 요청합니다"
                          >
                            {aiActionLoading === 'review' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3 text-[var(--ui-primary)]" />
                            )}
                            AI 리뷰
                          </Button>

                          <div ref={deliveryMenuRef} className="relative">
                            <button
                              type="button"
                              aria-expanded={deliveryMenuOpen}
                              aria-haspopup="menu"
                              onClick={() => setDeliveryMenuOpen((prev) => !prev)}
                              className="inline-flex h-6 items-center gap-0.5 rounded border border-[var(--ui-border)] bg-transparent px-1.5 text-[11px] text-[var(--ui-muted)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                            >
                              {DELIVERY_MODE_OPTIONS.find((o) => o.value === aiDeliveryMode)
                                ?.shortLabel ?? '채팅 요청'}
                              <ChevronDown className="h-3 w-3" />
                            </button>
                            {deliveryMenuOpen ? (
                              <div
                                role="menu"
                                aria-label="전달 방식 선택"
                                className="absolute left-0 top-full z-30 mt-1 w-44 rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-1 shadow-lg"
                              >
                                {DELIVERY_MODE_OPTIONS.map((opt) => (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={aiDeliveryMode === opt.value}
                                    onClick={() => selectAiDeliveryMode(opt.value)}
                                    className={`flex w-full items-center rounded px-2 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer ${
                                      aiDeliveryMode === opt.value
                                        ? 'bg-[var(--ui-accent-soft)] font-medium text-[var(--ui-primary)]'
                                        : 'text-[var(--ui-fg)] hover:bg-[var(--ui-hover)]'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {hasBothStagedAndUnstaged ? (
                          <div
                            role="group"
                            aria-label="AI 분석 대상 범위"
                            className="inline-flex items-center rounded border border-[var(--ui-border)] bg-[var(--ui-bg)] p-0.5"
                          >
                            <button
                              type="button"
                              aria-pressed={aiDiffScope === 'staged'}
                              onClick={() => setAiDiffScope('staged')}
                              className={`rounded px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                                aiDiffScope === 'staged'
                                  ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                                  : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                              }`}
                            >
                              Staged만 ({stagedVisibleCount})
                            </button>
                            <button
                              type="button"
                              aria-pressed={aiDiffScope === 'working'}
                              onClick={() => setAiDiffScope('working')}
                              className={`rounded px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                                aiDiffScope === 'working'
                                  ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                                  : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                              }`}
                            >
                              전체 ({visibleChangedFiles.length})
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <ul
                      ref={changedListScroll.ref}
                      onScroll={() => {
                        changedListScroll.onScroll();
                        if (contextMenu) setContextMenu(null);
                      }}
                      className={`divide-y divide-[var(--ui-border)] bg-[color-mix(in_srgb,var(--ui-changed)_4%,transparent)] ${
                        allFilesSectionOpen ? 'max-h-[240px] overflow-y-auto' : ''
                      }`}
                    >
                      {visibleChangedFiles.map((item) => (
                        <ChangedFileRow
                          key={item.path}
                          item={item}
                          compact
                          onOpen={openFile}
                          onContextMenu={openContextMenu}
                          onActionMenu={openContextMenuFromButton}
                        />
                      ))}
                      {visibleChangedFiles.length === 0 ? (
                        <li className="px-3.5 py-3 text-center text-[11.5px] text-[var(--ui-muted)]">
                          {changeScope === 'pr' && branchLoading && !branchChanges
                            ? '브랜치 변경을 불러오는 중…'
                            : hiddenTestCount > 0
                              ? '테스트 파일 말고는 바뀐 게 없어요.'
                              : changeScope === 'pr'
                                ? '이 브랜치에서 바뀐 파일이 없어요.'
                                : '바뀐 파일이 없어요.'}
                        </li>
                      ) : null}
                    </ul>
                  </div>
                ) : null}
              </section>

              <section aria-label="전체 파일">
                <button
                  type="button"
                  aria-expanded={allFilesSectionOpen}
                  onClick={() => setAllFilesSectionOpen((prev) => !prev)}
                  className="sticky top-0 z-10 flex w-full items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-section-hover)] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--ui-soft)]">
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)] motion-safe:transition-transform ${
                        allFilesSectionOpen ? '' : '-rotate-90'
                      }`}
                    />
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                    <span className="truncate">전체 파일</span>
                  </span>
                </button>
                {allFilesSectionOpen ? (
                  <div className="py-1">
                    <FileTreeNodes
                      nodes={treeData.tree}
                      tree={tree}
                      selection={treeSelection}
                      highlightedPath={highlightedTreePath}
                      dirRefs={dirRefs}
                      fileRefs={fileRefs}
                      onOpenFile={openFile}
                      onContextMenu={openTreeContextMenu}
                      onActionMenu={openTreeActionMenuFromButton}
                    />
                    {treeData.truncated ? (
                      <div className="px-3.5 py-2 text-[11px] text-[var(--ui-muted)]">
                        이 폴더의 항목이 많아 상위 5,000개만 표시되었습니다. 검색을 이용해 보세요.
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            </div>
          ) : (
            <div className="py-1">
              <FileTreeNodes
                nodes={treeData.tree}
                tree={tree}
                selection={treeSelection}
                highlightedPath={highlightedTreePath}
                dirRefs={dirRefs}
                fileRefs={fileRefs}
                onOpenFile={openFile}
                onContextMenu={openTreeContextMenu}
                onActionMenu={openTreeActionMenuFromButton}
              />
              {treeData.truncated ? (
                <div className="px-3.5 py-2 text-[11px] text-[var(--ui-muted)]">
                  이 폴더의 항목이 많아 상위 5,000개만 표시되었습니다. 검색을 이용해 보세요.
                </div>
              ) : null}
            </div>
          )}
        </div>

        {contextMenu ? (
          <FileContextMenu
            contextMenu={contextMenu}
            repoPath={repoPath}
            rootPath={rootPath}
            mcpMode={mcpMode}
            onClose={() => setContextMenu(null)}
            onOpenDiff={(path) => openFile(path, 'diff')}
            onCompareFiles={openCompare}
            onRevealInTree={(path) => void revealFileInTree(path)}
            onNewEntry={startNewEntry}
            onCreateMemoForFile={onCreateMemoForFile}
            onNotify={onNotify}
          />
        ) : null}

        <NewEntryDialog
          request={newEntry}
          onOpenChange={(open) => {
            if (!open) setNewEntry(null);
          }}
          onSubmit={createEntry}
        />
      </div>
    </>
  );
}
