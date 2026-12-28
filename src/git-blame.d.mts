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

export interface ParsedGitBlame {
  commits: Record<string, BlameCommitMeta>;
  lineShas: string[];
  startLine: number;
  endLine: number;
}

export function parseGitBlamePorcelain(
  raw: string,
  options?: { startLine?: number },
): ParsedGitBlame;
