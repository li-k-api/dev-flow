import type {
  GitGraphCommit,
  GitHubIssue,
  IndexedCommit,
  IssueGitLink,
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

export function extractIssueNumberFromBranch(branchName: string | null | undefined): number | null;

export function extractIssueNumbersFromText(text: string | null | undefined): number[];

export function tokenizeIssueReferences(text: string): IssueSubjectToken[];

export function buildIssueGitIndex(input?: {
  commits?: RawCommitForIndex[];
  tags?: RawTagInfo[];
  headSha?: string | null;
}): IssueGitIndex;

export function groupIssuesByRelease(input?: {
  issues?: GitHubIssue[];
  gitIndex?: IssueGitIndex | null;
  branchIssueNumber?: number | null;
  searchQuery?: string;
}): GroupedReleaseIssues;
