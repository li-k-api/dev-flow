import type { FileGitStatus } from '@/types';

const STATUS_BADGE_STYLES: Record<
  FileGitStatus,
  { label: string; className: string; title: string }
> = {
  M: {
    label: 'M',
    className:
      'border-[color-mix(in_srgb,var(--ui-changed)_38%,transparent)] bg-[color-mix(in_srgb,var(--ui-changed)_12%,transparent)] text-[var(--ui-changed)]',
    title: '수정됨 (Modified)',
  },
  A: {
    label: 'A',
    className:
      'border-[color-mix(in_srgb,var(--ui-ok)_38%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_12%,transparent)] text-[var(--ui-ok)]',
    title: '추가됨 (Added)',
  },
  '?': {
    label: 'U',
    className:
      'border-[color-mix(in_srgb,var(--ui-ok)_38%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_12%,transparent)] text-[var(--ui-ok)]',
    title: '추적 안 됨 (Untracked)',
  },
  D: {
    label: 'D',
    className:
      'border-[color-mix(in_srgb,var(--ui-bad)_38%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_12%,transparent)] text-[var(--ui-bad)]',
    title: '삭제됨 (Deleted)',
  },
  R: {
    label: 'R',
    className:
      'border-[color-mix(in_srgb,var(--ui-primary)_38%,transparent)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]',
    title: '이름 변경 (Renamed)',
  },
  U: {
    label: '!',
    className:
      'border-[color-mix(in_srgb,var(--ui-bad)_45%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_14%,transparent)] text-[var(--ui-bad)]',
    title: '충돌 (Unmerged)',
  },
};

export function FileStatusBadge({
  status,
  staged,
  unstaged,
  additions,
  deletions,
}: {
  status?: FileGitStatus | null;
  staged?: boolean;
  unstaged?: boolean;
  additions?: number | null;
  deletions?: number | null;
}) {
  if (!status) return null;
  const meta = STATUS_BADGE_STYLES[status] || STATUS_BADGE_STYLES.M;
  const stagedTitle = staged && unstaged ? 'Staged + Unstaged 변경 포함' : 'Staged 변경';
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {additions !== null &&
      additions !== undefined &&
      deletions !== null &&
      deletions !== undefined ? (
        <span className="font-mono-code tabular text-[10.5px]">
          {additions > 0 ? <span className="text-[var(--ui-ok)]">+{additions}</span> : null}
          {additions > 0 && deletions > 0 ? ' ' : null}
          {deletions > 0 ? <span className="text-[var(--ui-bad)]">-{deletions}</span> : null}
        </span>
      ) : null}
      {staged ? (
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--ui-ok)]" title={stagedTitle} />
      ) : null}
      <span
        title={meta.title}
        className={`font-mono-code inline-flex h-4 min-w-[16px] items-center justify-center rounded border px-1 text-[10px] font-semibold leading-none ${meta.className}`}
      >
        {meta.label}
      </span>
    </span>
  );
}

/** Small "HTML" / "MD" / "JSON" tag next to files that have a rich preview. */
export function PreviewBadge({ label }: { label: string | null }) {
  if (!label) return null;
  return (
    <span className="shrink-0 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1 py-[1px] text-[9.5px] font-medium leading-none text-[var(--ui-muted)]">
      {label}
    </span>
  );
}

/** Orange pill with the number of changed files under a folder. */
export function ChangedCountPill({ count }: { count: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--ui-changed)_38%,transparent)] bg-[color-mix(in_srgb,var(--ui-changed)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--ui-changed)]"
      title={`하위 변경 파일 ${count}개`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--ui-changed)]" />
      <span className="font-mono-code tabular">{count}</span>
    </span>
  );
}
