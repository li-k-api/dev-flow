import {
  Check,
  CheckCircle2,
  ChevronDown,
  FolderGit2,
  GitBranch,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDismiss } from '@/lib/use-dismiss';
import type { CheckOverallStatus, GitInfo, WorkspaceSummary } from '@/types';

interface HeaderBarProps {
  repoPath: string | null;
  git: GitInfo | null;
  branchIssueNumber: number | null;
  canJumpToIssue: boolean;
  workspaces: WorkspaceSummary[];
  workspaceLocked?: boolean;
  /** The panel knows its own conversation and follows that conversation's folder. */
  followsPanelConversation?: boolean;
  loading: boolean;
  deletingWorkspacePath?: string | null;
  presetCustomized?: boolean;
  checksSummary?: {
    status: CheckOverallStatus;
    label: string;
    hasChecks: boolean;
  } | null;
  onRefresh: () => void;
  onOpenCommandPalette?: () => void;
  onOpenChecksDialog?: () => void;
  onOpenPresetDialog?: () => void;
  onSelectWorkspace: (nextPath: string) => void;
  onDeleteWorkspace?: (targetPath: string) => void;
  onEnableAutoFollow?: () => void;
  onJumpToIssue: (issueNumber: number) => void;
}

export function HeaderBar({
  repoPath,
  git,
  branchIssueNumber,
  canJumpToIssue,
  workspaces,
  workspaceLocked = false,
  followsPanelConversation = false,
  loading,
  deletingWorkspacePath = null,
  presetCustomized = false,
  checksSummary = null,
  onRefresh,
  onOpenCommandPalette,
  onOpenChecksDialog,
  onOpenPresetDialog,
  onSelectWorkspace,
  onDeleteWorkspace,
  onEnableAutoFollow,
  onJumpToIssue,
}: HeaderBarProps) {
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const wsMenuRef = useRef<HTMLDivElement | null>(null);

  useDismiss(wsMenuOpen, wsMenuRef, () => setWsMenuOpen(false));

  const repoLabel = repoPath ? folderName(repoPath) : '워크스페이스 선택';
  const subRepoCount = git?.isMultiRepo ? (git.subRepos?.length ?? 0) : 0;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  const handleSubmitPath = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    setWsMenuOpen(false);
    setCustomPath('');
    onSelectWorkspace(trimmed);
  };

  return (
    <header className="shrink-0 bg-[var(--ui-bg)]">
      {/* Single Row: Repo Switcher / Dirty / Active Issue + Refresh */}
      <div className="flex items-center justify-between gap-2 px-2.5 sm:px-3.5 pt-2.5 pb-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <div ref={wsMenuRef} className="relative flex min-w-0 items-center">
            <button
              type="button"
              onClick={() => setWsMenuOpen((prev) => !prev)}
              aria-expanded={wsMenuOpen}
              aria-haspopup="dialog"
              title={
                repoPath
                  ? `${repoPath}${workspaceLocked ? ' (수동 고정됨)' : ''} · 클릭해 워크스페이스 전환`
                  : '워크스페이스 선택'
              }
              className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
            >
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
              <span className="truncate font-semibold text-[var(--ui-fg)]">{repoLabel}</span>
              {repoPath && git?.remoteSlug ? <OriginBadge slug={git.remoteSlug} /> : null}
              {subRepoCount > 0 ? (
                <span
                  className="font-mono-code tabular shrink-0 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10px] font-medium text-[var(--ui-soft)]"
                  title={`하위 Git 저장소 ${subRepoCount}개 탐지됨`}
                >
                  {subRepoCount} repos
                </span>
              ) : null}
              {workspaceLocked ? (
                <Lock
                  className="h-2.5 w-2.5 shrink-0 text-[var(--ui-primary)]"
                  aria-label="수동 워크스페이스 고정됨"
                />
              ) : null}
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
            </button>

            {wsMenuOpen ? (
              <div
                role="dialog"
                aria-label="워크스페이스 전환"
                className="absolute left-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-24px)] rounded-lg border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-2.5 text-xs text-[var(--ui-fg)] shadow-lg"
              >
                <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-2 py-1 text-[11px]">
                  {workspaceLocked ? (
                    <>
                      <span className="flex items-center gap-1 font-medium text-[var(--ui-primary)]">
                        <Lock className="h-3 w-3 shrink-0" />
                        <span>수동 고정됨</span>
                      </span>
                      {onEnableAutoFollow ? (
                        <button
                          type="button"
                          onClick={() => {
                            setWsMenuOpen(false);
                            onEnableAutoFollow();
                          }}
                          className="rounded px-1.5 py-0.5 font-medium text-[var(--ui-primary)] hover:bg-[var(--ui-accent-soft)] cursor-pointer"
                        >
                          자동 추적 켜기
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-[var(--ui-muted)]">
                      {followsPanelConversation
                        ? '이 대화의 폴더 자동 추적 중'
                        : '활성 대화 폴더 자동 추적 중'}
                    </span>
                  )}
                </div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--ui-muted)]">
                  워크스페이스 경로 열기
                </div>
                <form onSubmit={handleSubmitPath} className="flex items-center gap-1.5">
                  <Input
                    value={customPath}
                    onChange={(e) => setCustomPath(e.target.value)}
                    placeholder="/Users/.../my-repo"
                    className="h-7 flex-1 font-mono-code text-[11.5px]"
                  />
                  <Button type="submit" size="sm" variant="default" className="h-7 px-2.5">
                    열기
                  </Button>
                </form>

                {workspaces.length > 0 ? (
                  <div className="mt-2.5 border-t border-[var(--ui-border)] pt-2">
                    <div className="mb-1 text-[11px] font-medium text-[var(--ui-muted)]">
                      최근 워크스페이스
                    </div>
                    <div className="max-h-48 space-y-0.5 overflow-y-auto">
                      {workspaces.map((ws) => {
                        const isCurrent = ws.repoPath === repoPath;
                        const name = folderName(ws.repoPath);
                        const isDeleting = deletingWorkspacePath === ws.repoPath;
                        return (
                          <div
                            key={ws.repoPath}
                            className={`group flex items-center gap-1 rounded pr-1 transition-colors ${
                              isCurrent
                                ? 'bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]'
                                : 'hover:bg-[var(--ui-hover)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setWsMenuOpen(false);
                                onSelectWorkspace(ws.repoPath);
                              }}
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1.5 text-left cursor-pointer"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate font-medium">{name}</span>
                                  {ws.remoteSlug ? <OriginBadge slug={ws.remoteSlug} /> : null}
                                </div>
                                <div className="font-mono-code truncate text-[10.5px] text-[var(--ui-muted)]">
                                  {ws.repoPath}
                                </div>
                              </div>
                              {isCurrent ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                            </button>
                            {onDeleteWorkspace ? (
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => onDeleteWorkspace(ws.repoPath)}
                                title="목록에서 삭제 (로컬 파일은 유지됨)"
                                aria-label={`${name} 워크스페이스 목록에서 삭제`}
                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] opacity-60 transition-colors group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[color-mix(in_srgb,var(--ui-bad)_14%,transparent)] hover:text-[var(--ui-bad)] disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {repoPath && onOpenPresetDialog ? (
                  <div className="mt-2 border-t border-[var(--ui-border)] pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setWsMenuOpen(false);
                        onOpenPresetDialog();
                      }}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--ui-soft)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--ui-primary)]" />
                      <span>현재 워크스페이스 프리셋 설정…</span>
                      {presetCustomized ? (
                        <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[var(--ui-primary)]" />
                      ) : null}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {(git?.dirtyCount ?? 0) > 0 ? (
            <span className="tabular shrink-0 text-[var(--ui-changed)]">
              · 변경 {git?.dirtyCount}
            </span>
          ) : null}
          {branchIssueNumber && canJumpToIssue ? (
            <button
              type="button"
              onClick={() => onJumpToIssue(branchIssueNumber)}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[1px] font-mono-code text-[10.5px] font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
              title={`현재 브랜치(${git?.branch || ''}) 이슈 #${branchIssueNumber} 열기`}
            >
              <GitBranch className="h-2.5 w-2.5" />#{branchIssueNumber}
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onOpenChecksDialog &&
          repoPath &&
          (checksSummary?.hasChecks || checksSummary?.status !== 'idle') ? (
            <button
              type="button"
              onClick={onOpenChecksDialog}
              title={`워크스페이스 품질 점검 열기 (${checksSummary?.label || '점검'})`}
              aria-label={`품질 점검 상태: ${checksSummary?.label || '대기'}`}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                checksSummary?.status === 'running'
                  ? 'border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]'
                  : checksSummary?.status === 'passed'
                    ? 'border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] text-[var(--ui-ok)]'
                    : checksSummary?.status === 'failed'
                      ? 'border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] text-[var(--ui-bad)]'
                      : 'border-[var(--ui-border)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]'
              }`}
            >
              {checksSummary?.status === 'running' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : checksSummary?.status === 'passed' ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : checksSummary?.status === 'failed' ? (
                <XCircle className="h-3 w-3" />
              ) : (
                <Terminal className="h-3 w-3" />
              )}
              <span className="font-mono-code tabular hidden min-[420px]:inline max-w-[110px] truncate">
                {checksSummary?.label || '점검'}
              </span>
            </button>
          ) : null}
          {onOpenCommandPalette ? (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title={`통합 빠른 이동 (${isMac ? '⌘K' : 'Ctrl+K'})`}
              aria-label="통합 빠른 이동 열기"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-2 text-[11.5px] text-[var(--ui-muted)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
            >
              <Search className="h-3 w-3" />
              <span className="hidden sm:inline">검색</span>
              <kbd className="font-mono-code hidden rounded border border-[var(--ui-border-strong)] bg-[var(--ui-card)] px-1 text-[10px] leading-4 text-[var(--ui-muted)] sm:inline">
                {isMac ? '⌘K' : 'Ctrl+K'}
              </kbd>
            </button>
          ) : null}
          {onOpenPresetDialog && repoPath ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onOpenPresetDialog}
              title={
                presetCustomized
                  ? '워크스페이스 프리셋 설정 (커스텀 적용 중)'
                  : '워크스페이스 프리셋 설정'
              }
              aria-label="워크스페이스 프리셋 설정"
              className="relative"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {presetCustomized ? (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--ui-primary)]"
                />
              ) : null}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            disabled={loading}
            title="새로고침"
            aria-label="새로고침"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>
    </header>
  );
}

function folderName(repoPath: string): string {
  return repoPath.split('/').filter(Boolean).pop() || repoPath;
}

/** Marks a workspace whose `origin` remote points at GitHub; the slug shows on hover. */
function OriginBadge({ slug }: { slug: string }) {
  return (
    <span
      className="font-mono-code shrink-0 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10px] font-medium text-[var(--ui-soft)]"
      title={`origin: ${slug}`}
    >
      origin
    </span>
  );
}
