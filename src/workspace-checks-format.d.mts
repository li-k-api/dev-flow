import type { CheckCategory, CheckRunRecord } from '../sidecars/workspace-hub/web/src/types';

export const CHECK_CATEGORIES: readonly CheckCategory[];
export const CHECK_CATEGORY_LABELS: Readonly<Record<CheckCategory, string>>;

export function stripAnsi(text: string): string;
export function formatDurationMs(durationMs?: number | null): string;
export function extractFailureExcerpt(output: string, maxBytes?: number): string;
export function summarizeCheckRun(
  output: string,
  status: CheckRunRecord['status'],
  exitCode?: number | null,
): string;
export function buildCheckFailurePrompt(
  run: Pick<
    CheckRunRecord,
    | 'checkId'
    | 'category'
    | 'label'
    | 'commandPreview'
    | 'status'
    | 'exitCode'
    | 'durationMs'
    | 'output'
    | 'outputTruncated'
  >,
  options?: { repoPath?: string | null; branch?: string | null },
): string;
