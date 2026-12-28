import type {
  IssueDraftPrefill,
  MemoLinks,
  MemoNote,
} from '../sidecars/workspace-hub/web/src/types';

export const MAX_LINKS_PER_KIND: number;

export function normalizeMemoLinks(rawLinks: unknown): MemoLinks | undefined;

export function sortMemosPinnedFirst(notes: MemoNote[]): MemoNote[];

export function findMemosForFile(
  notes: MemoNote[],
  target: { repoPath?: string | null; filePath?: string | null },
): MemoNote[];

export function findMemosForIssue(
  notes: MemoNote[],
  target: {
    repoPath?: string | null;
    remoteSlug?: string | null;
    issueNumber?: number | null;
  },
): MemoNote[];

export function formatMemoIssueDraft(
  note: Pick<MemoNote, 'id' | 'title' | 'content'>,
): IssueDraftPrefill;
