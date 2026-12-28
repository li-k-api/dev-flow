import type {
  DiffBundleFileEntry,
  DiffBundleMode,
  DiffBundleResponse,
} from '../sidecars/workspace-hub/web/src/types';

export interface RawDiffBundleFileInput {
  path: string;
  oldPath?: string | null;
  status?: string;
  staged?: boolean;
  unstaged?: boolean;
  additions?: number | null;
  deletions?: number | null;
  diff?: string;
  isBinary?: boolean;
  skippedReason?: string | null;
}

export interface TruncatedDiffBundleResult {
  files: DiffBundleFileEntry[];
  diffText: string;
  includedDiffCount: number;
  omittedDiffFiles: Array<{ path: string; reason: string }>;
  truncated: boolean;
  totalAdditions: number;
  totalDeletions: number;
}

export function isGeneratedOrLockPath(relPath: string | null | undefined): boolean;

export function truncateDiffBundle(
  fileEntries: RawDiffBundleFileInput[],
  options?: { maxFileBytes?: number; maxTotalBytes?: number },
): TruncatedDiffBundleResult;

export function formatDiffBundleSummary(bundle: Partial<DiffBundleResponse>): string;

export function buildCommitDraftPrompt(bundle: Partial<DiffBundleResponse>): string;

export function buildDiffReviewPrompt(bundle: Partial<DiffBundleResponse>): string;

export type { DiffBundleFileEntry, DiffBundleMode, DiffBundleResponse };
