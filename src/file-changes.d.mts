import type {
  ChangedFileSummary,
  FileGitStatus,
  FileSearchResult,
} from '../sidecars/workspace-hub/web/src/types';

export interface ChangedStatusCount {
  status: FileGitStatus;
  label: string;
  count: number;
}

export interface ChangedFilesSummary {
  total: number;
  stagedCount: number;
  counts: ChangedStatusCount[];
}

export interface SearchPartitionResult {
  matchedChanged: ChangedFileSummary[];
  otherResults: FileSearchResult[];
}

export function summarizeChangedFiles(
  changedFiles: ChangedFileSummary[] | null | undefined,
): ChangedFilesSummary;

export function partitionSearchResults(
  searchResults: FileSearchResult[] | null | undefined,
  changedFiles: ChangedFileSummary[] | null | undefined,
  rawQuery: string,
): SearchPartitionResult;

export function formatChangedSubtitle(
  item: Pick<ChangedFileSummary, 'path' | 'oldPath' | 'status'> | null | undefined,
): string;

export function isTestPath(relPath: string | null | undefined): boolean;
