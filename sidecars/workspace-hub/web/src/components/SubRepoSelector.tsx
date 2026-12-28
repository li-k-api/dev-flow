import { Check, ChevronDown, FolderGit2, GitBranch } from 'lucide-react';
import { useRef, useState } from 'react';
import { useDismiss } from '@/lib/use-dismiss';
import type { SubRepoInfo } from '@/types';

interface SubRepoSelectorProps {
  subRepos?: SubRepoInfo[];
  selectedRepoPath?: string | null;
  onSelect?: (repoPath: string) => void;
  showRemoteHint?: boolean;
}

export function SubRepoSelector({
  subRepos = [],
  selectedRepoPath = null,
  onSelect,
  showRemoteHint = false,
}: SubRepoSelectorProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useDismiss(open, menuRef, () => setOpen(false));

  if (subRepos.length === 0) return null;

  const active = subRepos.find((r) => r.repoPath === selectedRepoPath) ?? subRepos[0] ?? null;
  if (!active) return null;
  const activeIdx = subRepos.findIndex((r) => r.repoPath === active.repoPath);

  return (
    <div
      ref={menuRef}
      className="relative flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-xs"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={`${active.relPath}${active.branch ? ` (${active.branch})` : ''} · 클릭해 저장소 전환`}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)] px-2 py-1 text-left transition-colors hover:border-[var(--ui-border-strong)] hover:bg-[var(--ui-hover)] cursor-pointer"
      >
        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--ui-primary)]" />
        <span className="font-mono-code min-w-0 truncate font-semibold text-[var(--ui-fg)]">
          {active.relPath}
        </span>
        {active.branch ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-1.5 py-[1px] font-mono-code text-[10.5px] text-[var(--ui-soft)]">
            <GitBranch className="h-2.5 w-2.5 text-[var(--ui-muted)]" />
            <span className="max-w-[96px] truncate">{active.branch}</span>
          </span>
        ) : null}
        {(active.dirtyCount ?? 0) > 0 ? (
          <span className="font-mono-code tabular shrink-0 rounded bg-[color-mix(in_srgb,var(--ui-changed)_14%,transparent)] px-1.5 py-[1px] text-[10.5px] font-semibold text-[var(--ui-changed)]">
            {active.dirtyCount}
          </span>
        ) : null}
        <span className="font-mono-code tabular ml-auto shrink-0 text-[10.5px] text-[var(--ui-muted)]">
          {activeIdx >= 0 ? `${activeIdx + 1}/${subRepos.length}` : `${subRepos.length}개`}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label="하위 Git 저장소 선택"
          className="absolute left-3.5 right-3.5 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-lg border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-1 text-xs text-[var(--ui-fg)] shadow-lg"
        >
          {subRepos.map((repo) => {
            const isSelected = repo.repoPath === active.repoPath;
            const noRemote = showRemoteHint && !repo.remoteSlug;
            return (
              <button
                key={repo.repoPath}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  setOpen(false);
                  if (repo.repoPath !== active.repoPath) {
                    onSelect?.(repo.repoPath);
                  }
                }}
                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]'
                    : 'hover:bg-[var(--ui-hover)]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                    <span className="font-mono-code truncate font-medium">{repo.relPath}</span>
                    {repo.branch ? (
                      <span className="font-mono-code shrink-0 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-1 py-[0.5px] text-[10px] text-[var(--ui-soft)]">
                        {repo.branch}
                      </span>
                    ) : null}
                    {(repo.dirtyCount ?? 0) > 0 ? (
                      <span className="font-mono-code tabular shrink-0 text-[10.5px] font-semibold text-[var(--ui-changed)]">
                        · {repo.dirtyCount}
                      </span>
                    ) : null}
                  </div>
                  {repo.remoteSlug || noRemote ? (
                    <div className="font-mono-code mt-0.5 truncate pl-5 text-[10.5px] text-[var(--ui-muted)]">
                      {repo.remoteSlug ? repo.remoteSlug : '원격 없음'}
                    </div>
                  ) : null}
                </div>
                {isSelected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
