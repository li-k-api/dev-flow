import {
  Archive,
  ChevronDown,
  ChevronRight,
  FileCode2,
  GitBranch,
  Loader2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { SubRepoSelector } from '@/components/SubRepoSelector';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/sidecar';
import { formatShortTime } from '@/lib/utils';
import type {
  GitCommitFileChange,
  GitStashApplyResponse,
  GitStashDetailResponse,
  GitStashEntry,
  GitStashListResponse,
  SubRepoInfo,
} from '@/types';

interface StashDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoPath: string | null;
  subRepos?: SubRepoInfo[];
  selectedSubRepoPath?: string | null;
  onSelectSubRepo?: (repoPath: string) => void;
  onMutated: (info?: { conflict?: boolean; count?: number }) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function StashDialog({
  open,
  onOpenChange,
  repoPath,
  subRepos = [],
  selectedSubRepoPath = null,
  onSelectSubRepo,
  onMutated,
  onNotify,
}: StashDialogProps) {
  const [stashes, setStashes] = useState<GitStashEntry[]>([]);
  const [dirtyCount, setDirtyCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [expandedRef, setExpandedRef] = useState<string | null>(null);
  const [detailsByRef, setDetailsByRef] = useState<Record<string, GitCommitFileChange[]>>({});
  const [detailLoadingRef, setDetailLoadingRef] = useState<string | null>(null);
  const [confirmDropRef, setConfirmDropRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStashes = useCallback(async () => {
    if (!repoPath) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ repoPath });
      const data = await apiFetch<GitStashListResponse>(`/api/git/stashes?${qs.toString()}`);
      setStashes(Array.isArray(data.stashes) ? data.stashes : []);
      setDirtyCount(data.dirtyCount ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [repoPath]);

  useEffect(() => {
    if (!open) return;
    setExpandedRef(null);
    setDetailsByRef({});
    setConfirmDropRef(null);
    setError(null);
    void loadStashes();
  }, [open, loadStashes]);

  const toggleExpand = async (ref: string) => {
    if (expandedRef === ref) {
      setExpandedRef(null);
      return;
    }
    setExpandedRef(ref);
    if (!repoPath || detailsByRef[ref]) return;
    setDetailLoadingRef(ref);
    try {
      const qs = new URLSearchParams({ repoPath, ref });
      const data = await apiFetch<GitStashDetailResponse>(`/api/git/stash-detail?${qs.toString()}`);
      setDetailsByRef((prev) => ({ ...prev, [ref]: data.files || [] }));
    } catch (err) {
      onNotify(`스태시 상세 조회 실패: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setDetailLoadingRef((prev) => (prev === ref ? null : prev));
    }
  };

  const handleCreateStash = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoPath || saving) return;
    setSaving(true);
    setError(null);
    try {
      const data = await apiFetch<{
        ok: boolean;
        created?: boolean;
        reason?: string;
        stashes?: GitStashEntry[];
      }>('/api/git/stashes', {
        method: 'POST',
        body: JSON.stringify({
          repoPath,
          message: message.trim(),
          includeUntracked,
        }),
      });
      const nextStashes = Array.isArray(data.stashes) ? data.stashes : [];
      setStashes(nextStashes);
      setDetailsByRef({});
      setExpandedRef(null);
      if (data.created === false) {
        onNotify('보관할 변경 사항이 없습니다.');
      } else {
        setMessage('');
        setDirtyCount(0);
        onNotify('현재 변경을 스태시에 보관했습니다.');
        onMutated({ count: nextStashes.length });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`스태시 보관 실패: ${msg}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleApplyStash = async (ref: string, pop: boolean) => {
    if (!repoPath || busyRef) return;
    setBusyRef(ref);
    setConfirmDropRef(null);
    setError(null);
    try {
      const data = await apiFetch<GitStashApplyResponse>('/api/git/stashes/apply', {
        method: 'POST',
        body: JSON.stringify({ repoPath, ref, pop }),
      });
      const nextStashes = Array.isArray(data.stashes) ? data.stashes : [];
      setStashes(nextStashes);
      setDetailsByRef({});
      setExpandedRef(null);
      if (data.conflict) {
        const count = data.conflictFiles?.length ?? 0;
        onNotify(
          count > 0
            ? `스태시 적용 중 충돌이 발생했습니다 (${count}개 파일). 스태시는 보존되었습니다.`
            : data.message || '스태시 적용 중 충돌이 발생했습니다. 스태시는 보존되었습니다.',
          true,
        );
        onMutated({ conflict: true, count: nextStashes.length });
        onOpenChange(false);
        return;
      }
      onNotify(pop ? `${ref} 스태시를 꺼내어 적용했습니다.` : `${ref} 스태시를 적용했습니다.`);
      onMutated({ count: nextStashes.length });
      void loadStashes();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`스태시 적용 실패: ${msg}`, true);
    } finally {
      setBusyRef(null);
    }
  };

  const handleDropStash = async (ref: string) => {
    if (!repoPath || busyRef) return;
    setBusyRef(ref);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; stashes?: GitStashEntry[] }>('/api/git/stashes', {
        method: 'DELETE',
        body: JSON.stringify({ repoPath, ref }),
      });
      const nextStashes = Array.isArray(data.stashes) ? data.stashes : [];
      setStashes(nextStashes);
      setConfirmDropRef(null);
      setDetailsByRef({});
      if (expandedRef === ref) setExpandedRef(null);
      onNotify(`${ref} 스태시를 삭제했습니다.`);
      onMutated({ count: nextStashes.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`스태시 삭제 실패: ${msg}`, true);
    } finally {
      setBusyRef(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(500px,calc(100vw-24px))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            <Archive className="h-4 w-4 text-[var(--ui-primary)]" />
            Git 스태시(Stash) 관리
            {stashes.length > 0 ? (
              <span className="font-mono-code tabular rounded bg-[var(--ui-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ui-muted)]">
                {stashes.length}
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>

        {subRepos.length > 0 ? (
          <div className="-mx-4 mb-3 border-y border-[var(--ui-border)]">
            <SubRepoSelector
              subRepos={subRepos}
              selectedRepoPath={selectedSubRepoPath}
              onSelect={onSelectSubRepo}
            />
          </div>
        ) : null}

        {/* Save current changes form */}
        <form
          onSubmit={(e) => void handleCreateStash(e)}
          className="mb-3 space-y-2 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-2.5"
        >
          <div className="flex items-center gap-1.5">
            <Input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="스태시 메모 (선택)"
              aria-label="스태시 메모"
              disabled={saving || dirtyCount === 0}
              className="h-7 flex-1 text-xs"
            />
            <Button
              type="submit"
              variant="default"
              size="sm"
              disabled={saving || dirtyCount === 0 || !repoPath}
              className="h-7 shrink-0"
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              현재 변경 보관
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ui-muted)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeUntracked}
                onChange={(e) => setIncludeUntracked(e.target.checked)}
                disabled={saving}
                className="h-3.5 w-3.5 rounded accent-[var(--ui-primary)]"
              />
              <span>추적 안 된 파일 포함 (-u)</span>
            </label>
            <span className="tabular">
              {dirtyCount > 0 ? `현재 변경 ${dirtyCount}개` : '작업 트리가 깨끗합니다.'}
            </span>
          </div>
        </form>

        {error ? (
          <div
            role="alert"
            className="mb-2 rounded border border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] px-2.5 py-1.5 text-[11.5px] text-[var(--ui-bad)]"
          >
            {error}
          </div>
        ) : null}

        {/* Saved stash list */}
        <div className="max-h-[320px] overflow-y-auto rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)]">
          {loading && stashes.length === 0 ? (
            <div className="flex items-center justify-center gap-2 p-5 text-xs text-[var(--ui-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              스태시 목록을 불러오는 중…
            </div>
          ) : stashes.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--ui-muted)]">
              저장된 스태시가 없습니다.
            </div>
          ) : (
            <ul className="divide-y divide-[var(--ui-border)]">
              {stashes.map((stash) => {
                const isExpanded = expandedRef === stash.ref;
                const isBusy = busyRef === stash.ref;
                const isConfirmingDrop = confirmDropRef === stash.ref;
                const files = detailsByRef[stash.ref];
                const isLoadingDetail = detailLoadingRef === stash.ref;

                return (
                  <li key={stash.ref} className="text-xs">
                    <div className="flex flex-col gap-1.5 px-2.5 py-2">
                      <div className="flex items-start gap-1.5">
                        <button
                          type="button"
                          onClick={() => void toggleExpand(stash.ref)}
                          aria-expanded={isExpanded}
                          aria-label={`${stash.ref} 변경 파일 보기`}
                          className="mt-0.5 rounded p-0.5 text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono-code shrink-0 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-primary)]">
                              {stash.ref}
                            </span>
                            {stash.branch ? (
                              <span className="font-mono-code inline-flex max-w-[140px] items-center gap-0.5 truncate rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10px] text-[var(--ui-soft)]">
                                <GitBranch className="h-2.5 w-2.5 shrink-0" />
                                <span className="truncate">{stash.branch}</span>
                              </span>
                            ) : null}
                            {stash.createdAt ? (
                              <span className="tabular ml-auto shrink-0 text-[10.5px] text-[var(--ui-muted)]">
                                {formatShortTime(stash.createdAt)}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="truncate font-medium text-[var(--ui-fg)]"
                            title={stash.message}
                          >
                            {stash.message}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-1 pl-6">
                        {isConfirmingDrop ? (
                          <>
                            <span className="mr-1 text-[11px] text-[var(--ui-bad)]">
                              정말 삭제할까요?
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => setConfirmDropRef(null)}
                              className="h-6 px-2 text-[11px]"
                            >
                              취소
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => void handleDropStash(stash.ref)}
                              className="h-6 px-2 text-[11px]"
                            >
                              {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                              삭제 확인
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyRef !== null}
                              onClick={() => void handleApplyStash(stash.ref, false)}
                              className="h-6 px-2 text-[11px]"
                            >
                              적용
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={busyRef !== null}
                              onClick={() => void handleApplyStash(stash.ref, true)}
                              className="h-6 px-2 text-[11px]"
                            >
                              꺼내기
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busyRef !== null}
                              onClick={() => setConfirmDropRef(stash.ref)}
                              className="h-6 px-2 text-[11px] text-[var(--ui-bad)] hover:bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] hover:text-[var(--ui-bad)]"
                              aria-label={`${stash.ref} 삭제`}
                            >
                              <Trash2 className="h-3 w-3" />
                              삭제
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    {isExpanded ? (
                      <div className="border-t border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-2 pl-7">
                        {isLoadingDetail ? (
                          <div className="flex items-center gap-1.5 text-[11px] text-[var(--ui-muted)]">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            변경 파일 목록 조회 중…
                          </div>
                        ) : !files || files.length === 0 ? (
                          <div className="text-[11px] text-[var(--ui-muted)]">변경 파일 없음</div>
                        ) : (
                          <ul className="space-y-1">
                            {files.map((file) => (
                              <li
                                key={file.path}
                                className="flex items-center justify-between gap-2 text-[11px]"
                              >
                                <span className="font-mono-code inline-flex min-w-0 flex-1 items-center gap-1.5 text-[var(--ui-fg)]">
                                  <FileCode2 className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
                                  <span className="truncate" title={file.path}>
                                    {file.path}
                                  </span>
                                </span>
                                <span className="font-mono-code tabular shrink-0 flex items-center gap-1">
                                  {file.additions === null && file.deletions === null ? (
                                    <span className="text-[var(--ui-muted)]">binary</span>
                                  ) : (
                                    <>
                                      <span className="text-[var(--ui-ok)]">
                                        +{file.additions ?? 0}
                                      </span>
                                      <span className="text-[var(--ui-bad)]">
                                        -{file.deletions ?? 0}
                                      </span>
                                    </>
                                  )}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
