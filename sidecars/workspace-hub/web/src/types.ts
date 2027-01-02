export interface SubRepoInfo {
  name: string;
  relPath: string;
  repoPath: string;
  branch?: string | null;
  headSha?: string | null;
  shortSha?: string | null;
  isMerge?: boolean;
  dirtyCount?: number;
  remoteUrl?: string | null;
  remoteSlug?: string | null;
}

export interface FileTreeNodeGitRepo {
  relPath: string;
  branch?: string | null;
  dirtyCount?: number;
  remoteSlug?: string | null;
}

export interface GitInfo {
  isGitRepo: boolean;
  isMultiRepo?: boolean;
  subRepos?: SubRepoInfo[];
  repoPath: string | null;
  branch?: string | null;
  headSha?: string | null;
  shortSha?: string | null;
  isMerge?: boolean;
  dirtyCount?: number;
  remoteUrl?: string | null;
  remoteSlug?: string | null;
}

export interface GitHubLabel {
  name: string;
  color?: string;
  description?: string;
}

export interface GitHubComment {
  author?: { login?: string };
  createdAt?: string;
  body?: string;
}

export interface GitHubIssue {
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED' | string;
  stateReason?: string | null;
  labels?: GitHubLabel[];
  updatedAt?: string;
  closedAt?: string | null;
  url?: string;
  body?: string;
  comments?: GitHubComment[];
}

export interface GitRef {
  type: 'head' | 'branch' | 'remote' | 'tag';
  name: string;
  isHead?: boolean;
}

export interface GitGraphCommit {
  sha: string;
  shortSha: string;
  parents: string[];
  refs: GitRef[];
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
}

export interface GitGraphResponse {
  available: boolean;
  reason?: string;
  branch?: string | null;
  headSha?: string | null;
  dirtyCount?: number;
  commits: GitGraphCommit[];
  hasMore: boolean;
}

export interface GitCommitFileChange {
  path: string;
  additions: number | null;
  deletions: number | null;
}

export interface GitCommitDetail extends GitGraphCommit {
  body: string;
  files: GitCommitFileChange[];
}

export type IssueViewMode = 'releases' | 'open' | 'all';

export interface ReleaseTagInfo {
  name: string;
  sha: string;
  date: string;
  message: string;
  prevTag: string | null;
  commitCount: number;
}

export interface IssueBranchLink {
  name: string;
  scope: 'local' | 'remote';
  sha: string;
  shortSha: string;
  isHead: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  committerDate: string;
}

export interface IssueDriveLinkInfo {
  fileId: string;
  fileName: string;
  completed: boolean;
  completedAt: string | null;
  updatedAt: string | null;
  driveUrl: string;
}

export type IssueTimelineEvent =
  | {
      kind: 'commit';
      id: string;
      timestamp: string;
      sha: string;
      shortSha: string;
      subject: string;
      tag: string | null;
      branches: IssueBranchLink[];
    }
  | {
      kind: 'branch';
      id: string;
      timestamp: string;
      branch: IssueBranchLink;
    }
  | {
      kind: 'release';
      id: string;
      timestamp: string;
      tagName: string;
      prevTag: string | null;
    }
  | {
      kind: 'drive';
      id: string;
      timestamp: string;
      driveLink: IssueDriveLinkInfo;
    };

export interface IssueGitLink {
  commitShas: string[];
  tags: string[];
  releaseTag: string | null;
  hasUnreleasedCommits: boolean;
  branches?: IssueBranchLink[];
}

export interface IndexedCommit extends GitGraphCommit {
  tag: string | null;
  issueNumbers: number[];
}

export interface IssueGitLinksResponse {
  available: boolean;
  branch?: string | null;
  branchIssueNumber?: number | null;
  tags: ReleaseTagInfo[];
  unreleasedCommitCount: number;
  issues: Record<string, IssueGitLink>;
  commitsBySha: Record<string, IndexedCommit>;
  driveLinks?: Record<string, IssueDriveLinkInfo>;
  cached?: boolean;
}

export type GitGraphFilter =
  | {
      kind: 'issue';
      issueNumber: number;
      issueTitle?: string;
      commits: GitGraphCommit[];
      focusSha?: string;
    }
  | {
      kind: 'tag';
      tagName: string;
      prevTag?: string | null;
      isUnreleased?: boolean;
      commits: GitGraphCommit[];
      loading?: boolean;
    }
  | {
      kind: 'branch';
      branchName: string;
      issueNumber?: number;
      commits: GitGraphCommit[];
      loading?: boolean;
    }
  | {
      kind: 'commit';
      sha: string;
      commits: GitGraphCommit[];
      loading?: boolean;
    };

export interface BlameCommitMeta {
  sha: string;
  shortSha: string;
  uncommitted: boolean;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  summary: string;
  issueNumbers: number[];
}

export interface GitBlameResponse {
  available: boolean;
  reason?: string;
  repoPath?: string | null;
  headSha?: string | null;
  totalLines: number;
  startLine: number;
  endLine: number;
  truncated: boolean;
  commits: Record<string, BlameCommitMeta>;
  lineShas: string[];
  cached?: boolean;
}

export type FileGitStatus = 'M' | 'A' | 'D' | 'R' | 'U' | '?';

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  ext?: string;
  size?: number;
  status?: FileGitStatus | null;
  staged?: boolean;
  unstaged?: boolean;
  additions?: number | null;
  deletions?: number | null;
  changedCount?: number;
  children?: FileTreeNode[];
  childrenLoaded?: boolean;
  truncated?: boolean;
  gitRepo?: FileTreeNodeGitRepo | null;
}

export interface ChangedFileSummary {
  path: string;
  oldPath?: string | null;
  status: FileGitStatus;
  staged: boolean;
  unstaged: boolean;
  additions: number | null;
  deletions: number | null;
  subRepo?: string | null;
  /** Commit the diff is taken against (set in the "PR 전체" view: the branch's merge-base). */
  diffBase?: string | null;
}

/** One repository's base for GET /api/git/branch-changes. */
export interface BranchChangesBase {
  subRepo: string | null;
  baseRef: string | null;
  baseRefSource?: 'preset' | 'auto';
  presetFallback?: boolean;
  mergeBase: string | null;
  branch: string | null;
  commitCount: number;
  error?: 'no-base' | 'no-merge-base';
}

/** GET /api/git/branch-changes: what the current branch changes since it left its base branch. */
export interface BranchChangesResponse {
  files: ChangedFileSummary[];
  bases: BranchChangesBase[];
}

export type DiffBundleMode = 'auto' | 'staged' | 'working' | 'branch';

export interface DiffBundleFileEntry {
  path: string;
  oldPath?: string | null;
  status: FileGitStatus;
  staged: boolean;
  unstaged: boolean;
  additions: number | null;
  deletions: number | null;
  isBinary: boolean;
  skippedReason: string | null;
  truncated: boolean;
}

/** GET /api/git/diff-bundle */
export interface DiffBundleResponse {
  repoPath: string;
  branch: string | null;
  branchIssueNumber: number | null;
  mode: DiffBundleMode;
  resolvedMode: 'staged' | 'working' | 'branch';
  baseRef: string | null;
  counts: {
    total: number;
    staged: number;
    unstaged: number;
    untracked: number;
  };
  files: DiffBundleFileEntry[];
  diffText: string;
  includedDiffCount: number;
  omittedDiffFiles: Array<{ path: string; reason: string }>;
  truncated: boolean;
  totalAdditions: number;
  totalDeletions: number;
}

/** POST /api/files/create */
export interface FileCreateResponse {
  ok: boolean;
  path: string;
  type: 'file' | 'dir';
}

export type GitOperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface GitStashEntry {
  ref: string;
  index: number;
  sha: string;
  shortSha: string;
  createdAt: string;
  branch: string | null;
  message: string;
}

export interface GitStashListResponse {
  available: boolean;
  repoPath: string | null;
  branch: string | null;
  dirtyCount: number;
  stashes: GitStashEntry[];
}

export interface GitStashDetailResponse {
  ref: string;
  files: GitCommitFileChange[];
}

export interface GitStashApplyResponse {
  ok: boolean;
  conflict: boolean;
  dropped: boolean;
  conflictFiles: string[];
  message?: string;
  stashes: GitStashEntry[];
}

export interface FileTreeResponse {
  isGitRepo: boolean;
  isMultiRepo?: boolean;
  subRepos?: SubRepoInfo[];
  gitOperation?: GitOperationKind | null;
  rootPath: string;
  totalFiles: number;
  changedFiles: ChangedFileSummary[];
  tree: FileTreeNode[];
  truncated: boolean;
}

export interface FileTreeDirResponse {
  isGitRepo: boolean;
  isMultiRepo?: boolean;
  rootPath: string;
  dir: string;
  entries: FileTreeNode[];
  truncated: boolean;
}

export interface FileSearchResult {
  name: string;
  path: string;
  type: 'dir' | 'file';
  ext?: string;
  status?: FileGitStatus | null;
  staged?: boolean;
  unstaged?: boolean;
  additions?: number | null;
  deletions?: number | null;
  changedCount?: number;
}

export interface FileSearchResponse {
  query: string;
  results: FileSearchResult[];
  truncated: boolean;
}

export interface FileContentSearchMatch {
  path: string;
  name: string;
  line: number;
  column: number;
  preview: string;
  matchStart: number;
  matchEnd: number;
  status: FileGitStatus | null;
}

export interface FileContentSearchResponse {
  query: string;
  results: FileContentSearchMatch[];
  truncated: boolean;
  scannedFiles: number;
}

export interface FileOpenRequest {
  path: string;
  line?: number;
  viewMode?: 'preview' | 'code' | 'diff';
  seq: number;
}

export type FilePreviewKind =
  | 'html'
  | 'svg'
  | 'markdown'
  | 'json'
  | 'csv'
  | 'env'
  | 'image'
  | 'pdf'
  | 'none';

export interface FileContentResponse {
  path: string;
  ext: string;
  size: number;
  isBinary: boolean;
  isImage: boolean;
  isHtml: boolean;
  isSvg?: boolean;
  previewKind?: FilePreviewKind;
  deleted?: boolean;
  tooLarge?: boolean;
  lineCount: number;
  content: string | null;
  /** sha256 of the file bytes when read; sent back on save to detect outside changes. */
  contentHash?: string;
  /** Token-free preview URL for HTML files (scoped to the workspace by a key). */
  previewUrl?: string | null;
  /** Absolute loopback preview URL for isolated MCP App iframes. */
  previewAbsoluteUrl?: string | null;
  /** Text file that can be saved back without changing its bytes (valid UTF-8, not under .git). */
  editable?: boolean;
  /** Whether git blame can be queried for this file. */
  blameAvailable?: boolean;
  /** Owning Git repository path for blame (differs from workspace root in multi-repo mode). */
  blameRepoPath?: string | null;
  /** Base ref for visual image/SVG before-after comparison (`HEAD` or `diffBase`). */
  baseRef?: string | null;
  /** Path at `baseRef` (tracks `oldPath` for renames). */
  basePath?: string | null;
  /** Whether a base revision exists for visual comparison (false for newly added/untracked). */
  hasBaseRevision?: boolean;
  status: ChangedFileSummary | null;
  diff: string;
}

/** GET /api/files/compare: one file diffed against another. */
export interface FileCompareResponse {
  left: string;
  right: string;
  /** Unified diff from left to right; '' when identical, binary or too large. */
  diff: string;
  identical: boolean;
  isBinary: boolean;
  tooLarge: boolean;
}

/** PUT /api/files/content */
export interface FileSaveResponse {
  ok: boolean;
  path: string;
  size: number;
  contentHash: string;
}

export interface MemoFileLink {
  repoPath: string;
  path: string;
}

export interface MemoIssueLink {
  number: number;
  repoPath?: string | null;
  remoteSlug?: string | null;
  titleSnapshot?: string | null;
}

export interface MemoLinks {
  files?: MemoFileLink[];
  issues?: MemoIssueLink[];
}

export interface MemoNote {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
  pinned?: boolean;
  links?: MemoLinks;
}

export interface IssueDraftPrefill {
  title: string;
  body: string;
  labels?: string[];
  sourceMemoId?: string | null;
}

export interface MemosState {
  activeId: string;
  notes: MemoNote[];
}

export type ActiveSessionSource =
  | 'explicit'
  | 'workspace-match'
  | 'hook-latest'
  | 'transcript-fallback';

export interface ActiveSessionMeta {
  conversationId: string;
  primaryWorkspace: string | null;
  workspacePaths: string[];
  modelName: string | null;
  lastPromptPreview: string;
  updatedAt: string | null;
  source: ActiveSessionSource;
}

/** GET /api/sync */
export interface SyncResponse {
  gitRev: number;
  issuesRev: number;
  changed: {
    git: boolean;
    issues: boolean;
  };
  gitChange: {
    refsChanged?: boolean;
    workingTreeChanged?: boolean;
    changedSubRepoPath?: string | null;
  } | null;
  issuesInvalidated: {
    issueNumber?: number | null;
    remoteSlug?: string | null;
  } | null;
  git: GitInfo | null;
  activeSession: ActiveSessionMeta | null;
}

export interface PickedElementAncestor {
  tagName: string;
  id: string | null;
  startLine: number;
  endLine: number;
  selector: string;
}

export interface PickedHtmlComponent {
  kind?: 'html' | 'svg';
  filePath: string;
  startLine: number;
  endLine: number;
  tagName: string;
  id: string | null;
  classes: string[];
  selector: string;
  textPreview: string;
  attributes: Record<string, string>;
  outerSnippet: string;
  ancestors?: PickedElementAncestor[];
  computedStyles?: Record<string, string>;
  boundingBox?: { width: number; height: number };
  append?: boolean;
}

export type ElementCaptureStatus = 'pending' | 'ready' | 'unsupported';

export interface PickedElementEntry {
  uid: string;
  component: PickedHtmlComponent;
  note: string;
  captureDataUrl: string | null;
  captureStatus: ElementCaptureStatus;
}

export interface WorkspaceSummary {
  repoPath: string;
  remoteSlug?: string | null;
  updatedAt?: string;
}

export interface WorkspacesListResponse {
  activeRepoPath: string | null;
  workspaces: WorkspaceSummary[];
}

export type TabId = 'files' | 'issues' | 'git-graph' | 'memo';
export type ChangeScope = 'working' | 'pr';
export type WorkspaceDeliveryMode = 'chat' | 'attach' | 'new-chat';

export interface WorkspacePreset {
  defaultTab: TabId;
  changeScope: ChangeScope;
  hideTests: boolean;
  aiDeliveryMode: WorkspaceDeliveryMode;
  devBranch: string | null;
  mainBranch: string | null;
}

export interface WorkspacePresetResponse {
  repoPath: string;
  exists: boolean;
  isCustomized: boolean;
  preset: WorkspacePreset;
  defaults?: WorkspacePreset;
  updatedAt: string | null;
}

export interface GitBranchesResponse {
  available: boolean;
  branches: string[];
  local: string[];
  remote: string[];
}

export type CheckCategory = 'test' | 'typecheck' | 'lint' | 'build';
export type CheckRunStatus = 'running' | 'passed' | 'failed' | 'cancelled' | 'timed_out';
export type CheckOverallStatus = 'idle' | 'running' | 'passed' | 'failed';

export interface WorkspaceCheckItem {
  id: string;
  category: CheckCategory;
  label: string;
  source: string;
  commandPreview: string;
  primary: boolean;
}

export interface CheckRunRecord {
  runId: string;
  checkId: string;
  category: CheckCategory;
  label: string;
  commandPreview: string;
  status: CheckRunStatus;
  startedAt: string;
  endedAt: string | null;
  durationMs: number;
  exitCode: number | null;
  signal: string | null;
  output: string;
  outputTruncated: boolean;
  summary: string;
}

export interface WorkspaceChecksStatusResponse {
  repoPath: string;
  activeRunId: string | null;
  activeCheckId: string | null;
  batchRunning: boolean;
  overallStatus: CheckOverallStatus;
  runsByCheckId: Record<string, CheckRunRecord>;
}

export interface WorkspaceChecksResponse extends WorkspaceChecksStatusResponse {
  checks: WorkspaceCheckItem[];
}

export interface DeleteWorkspaceResponse {
  ok: boolean;
  removedPath: string;
  wasActive: boolean;
  activeRepoPath: string | null;
  workspaces: WorkspaceSummary[];
}
