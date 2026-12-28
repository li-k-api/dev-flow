import type {
  GitGraphCommit,
  GitHubIssue,
  IndexedCommit,
  IssueBranchLink,
  IssueDriveLinkInfo,
  IssueGitLink,
  IssueTimelineEvent,
  ReleaseTagInfo,
} from '../sidecars/workspace-hub/web/src/types';

export type IssueSubjectToken =
  | { type: 'text'; value: string }
  | { type: 'issue'; issueNumber: number; raw: string };

export interface RawTagInfo {
  name: string;
  sha: string;
  date?: string;
  message?: string;
}

export interface RawBranchInfo {
  name: string;
  scope?: 'local' | 'remote';
  sha?: string;
  shortSha?: string;
  isHead?: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  gone?: boolean;
  committerDate?: string;
}

export interface RawCommitForIndex extends GitGraphCommit {
  body?: string;
}

export interface IssueGitIndex {
  tags: ReleaseTagInfo[];
  unreleasedCommitCount: number;
  issues: Record<string, IssueGitLink>;
  commitsBySha: Record<string, IndexedCommit>;
}

export interface ReleaseIssueTagGroup {
  tag: ReleaseTagInfo;
  issues: GitHubIssue[];
}

export interface GroupedReleaseIssues {
  openIssues: GitHubIssue[];
  unreleasedIssues: GitHubIssue[];
  tagGroups: ReleaseIssueTagGroup[];
  untaggedIssues: GitHubIssue[];
}

export type { IssueBranchLink, IssueDriveLinkInfo, IssueTimelineEvent };

export interface IssueBranchRules {
  devBranch?: string | null;
  mainBranch?: string | null;
}

export function extractIssueNumberFromBranch(
  branchName: string | null | undefined,
  options?: { branchRules?: IssueBranchRules | null },
): number | null;

export function extractIssueNumbersFromText(text: string | null | undefined): number[];

export function tokenizeIssueReferences(text: string): IssueSubjectToken[];

export function buildIssueGitIndex(input?: {
  commits?: RawCommitForIndex[];
  tags?: RawTagInfo[];
  branches?: RawBranchInfo[];
  headSha?: string | null;
  branchRules?: IssueBranchRules | null;
}): IssueGitIndex;

export function buildIssueTimeline(input?: {
  link?: IssueGitLink | null;
  commitsBySha?: Record<string, IndexedCommit>;
  tags?: ReleaseTagInfo[];
  driveLink?: IssueDriveLinkInfo | null;
}): IssueTimelineEvent[];

export function groupIssuesByRelease(input?: {
  issues?: GitHubIssue[];
  gitIndex?: IssueGitIndex | null;
  branchIssueNumber?: number | null;
  searchQuery?: string;
}): GroupedReleaseIssues;
