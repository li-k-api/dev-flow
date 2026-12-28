import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plus,
  Search,
  Sparkles,
  StickyNote,
  Tag,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SubRepoSelector } from '@/components/SubRepoSelector';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { handleMarkdownCodeCopyClick } from '@/lib/preview-interactions';
import { useDismiss } from '@/lib/use-dismiss';
import { useScrollMemory } from '@/lib/use-scroll-memory';
import { formatShortTime, safeExternalUrl } from '@/lib/utils';
import type {
  GitHubIssue,
  IssueDriveLinkInfo,
  IssueGitLink,
  IssueGitLinksResponse,
  IssueViewMode,
  MemoNote,
  SubRepoInfo,
} from '@/types';
import { buildIssueTimeline, groupIssuesByRelease } from '../../../../../src/issue-links.mjs';
import { findMemosForIssue } from '../../../../../src/memo-links.mjs';
import { renderMarkdownToSafeHtml } from '../../../../../src/preview-parsers.mjs';

interface IssuesTabProps {
  repoPath: string | null;
  /** Whether the Issues tab is the one on screen (it stays mounted while hidden). */
  isActive?: boolean;
  subRepos?: SubRepoInfo[];
  selectedSubRepoPath?: string | null;
  onSelectSubRepo?: (repoPath: string) => void;
  issues: GitHubIssue[];
  issuesLoading?: boolean;
  issuesAvailable: boolean;
  issuesReason: string;
  issueView: IssueViewMode;
  issueSearch: string;
  gitBranch: string | null;
  branchIssueNumber: number | null;
  gitLinks: IssueGitLinksResponse | null;
  selectedDetail: GitHubIssue | null;
  detailLoading?: boolean;
  remoteSlug?: string | null;
  memos?: MemoNote[];
  onOpenMemo?: (memoId: string) => void;
  onCreateLinkedMemoForIssue?: (issue: GitHubIssue) => void;
  onLinkExistingMemoToIssue?: (memoId: string, issue: GitHubIssue) => void;
  onUnlinkMemoFromIssue?: (memoId: string, issueNumber: number) => void;
  onViewChange: (next: IssueViewMode) => void;
  onSearchChange: (q: string) => void;
  onSelectIssue: (num: number | null) => void;
  onOpenCreateIssue: () => void;
  onOpenEditIssue: (issue: GitHubIssue) => void;
  onOpenCloseIssue: (num: number) => void;
  onReopenIssue: (num: number) => void;
  onStartAgentTask: (issue: GitHubIssue) => void;
  onPostComment: (num: number, body: string) => Promise<void>;
  onJumpToIssueCommits: (issueNumber: number, focusSha?: string) => void;
  onJumpToTagCommits: (tagName: string, prevTag: string | null, isUnreleased?: boolean) => void;
  onJumpToBranchCommits: (branchName: string, issueNumber?: number) => void;
}

interface IssueRowProps {
  issue: GitHubIssue;
  isBranchIssue: boolean;
  gitBranch: string | null;
  link: IssueGitLink | null;
  driveLink: IssueDriveLinkInfo | null;
  memoCount?: number;
  showReleaseBadge: boolean;
  onSelectIssue: (num: number) => void;
  onJumpToIssueCommits: (issueNumber: number) => void;
}

function IssueRow({
  issue,
  isBranchIssue,
  gitBranch,
  link,
  driveLink,
  memoCount = 0,
  showReleaseBadge,
  onSelectIssue,
  onJumpToIssueCommits,
}: IssueRowProps) {
  const isClosed = String(issue.state).toUpperCase() === 'CLOSED';
  const commitCount = link?.commitShas?.length ?? 0;
  const linkedBranches = link?.branches || [];

  const metaItems: string[] = [];
  for (const lbl of (issue.labels || []).slice(0, 2)) {
    if (lbl.name) metaItems.push(lbl.name);
  }
  const timeTarget = isClosed ? issue.closedAt || issue.updatedAt : issue.updatedAt;
  if (timeTarget) metaItems.push(formatShortTime(timeTarget));

  return (
    <div className="flex w-full items-center gap-2 px-3.5 py-2.5 transition-colors hover:bg-[var(--ui-hover)]">
      <button
        type="button"
        onClick={() => onSelectIssue(issue.number)}
        className="flex min-w-0 flex-1 items-start gap-2.5 text-left cursor-pointer"
      >
        <span
          className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
          style={{
            backgroundColor: isClosed ? 'var(--ui-muted)' : 'var(--ui-ok)',
          }}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`truncate text-[14px] font-medium ${
                isClosed ? 'text-[var(--ui-muted)]' : 'text-[var(--ui-fg)]'
              }`}
            >
              {issue.title}
            </span>
            <span className="font-mono-code tabular shrink-0 text-[12.5px] text-[var(--ui-muted)]">
              #{issue.number}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--ui-muted)]">
            {isBranchIssue ? (
              <span
                className="inline-flex items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-primary)]"
                title={gitBranch ? `현재 브랜치 (${gitBranch})` : '현재 브랜치'}
              >
                <GitBranch className="h-2.5 w-2.5" />
                현재 브랜치
              </span>
            ) : linkedBranches.length > 0 ? (
              <span
                className="inline-flex max-w-[140px] items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] font-mono-code text-[10.5px] text-[var(--ui-soft)]"
                title={linkedBranches.map((b) => b.name).join(', ')}
              >
                <GitBranch className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">
                  {linkedBranches.length === 1
                    ? linkedBranches[0].name
                    : `브랜치 ${linkedBranches.length}`}
                </span>
              </span>
            ) : null}
            {driveLink ? (
              <span
                className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-[0.5px] text-[10.5px] font-medium ${
                  driveLink.completed
                    ? 'border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] text-[var(--ui-ok)]'
                    : 'border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-soft)]'
                }`}
                title={driveLink.fileName}
              >
                <FileText className="h-2.5 w-2.5 shrink-0" />
                {driveLink.completed ? 'Drive 완료' : 'Drive'}
              </span>
            ) : null}
            {memoCount > 0 ? (
              <span
                className="inline-flex items-center gap-0.5 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-soft)]"
                title={`연결된 메모 ${memoCount}개`}
              >
                <StickyNote className="h-2.5 w-2.5 shrink-0 text-[var(--ui-warn)]" />
                메모 {memoCount}
              </span>
            ) : null}
            {showReleaseBadge && link?.releaseTag ? (
              <span className="inline-flex items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-1.5 py-[0.5px] font-mono-code text-[10.5px] font-medium text-[var(--ui-warn)]">
                <Tag className="h-2.5 w-2.5" />
                {link.releaseTag}
              </span>
            ) : showReleaseBadge && isClosed && (link?.hasUnreleasedCommits ?? commitCount > 0) ? (
              <span className="inline-flex items-center rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-soft)]">
                미배포
              </span>
            ) : null}
            {metaItems.map((item, idx) => (
              <span key={`${item}-${idx}`}>
                {idx > 0 ? '· ' : ''}
                {item}
              </span>
            ))}
          </div>
        </div>
      </button>

      {commitCount > 0 ? (
        <button
          type="button"
          onClick={() => onJumpToIssueCommits(issue.number)}
          title={`연결된 커밋 ${commitCount}개 Graph에서 보기`}
          aria-label={`#${issue.number} 연결된 커밋 ${commitCount}개 보기`}
          className="font-mono-code tabular inline-flex shrink-0 items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ui-soft)] transition-colors hover:border-[var(--ui-primary)] hover:bg-[var(--ui-accent-soft)] hover:text-[var(--ui-primary)] cursor-pointer"
        >
          <GitCommitHorizontal className="h-3 w-3" />
          {commitCount}
        </button>
      ) : null}
    </div>
  );
}

export function IssuesTab({
  repoPath,
  isActive = true,
  subRepos = [],
  selectedSubRepoPath = null,
  onSelectSubRepo,
  issues,
  issuesLoading = false,
  issuesAvailable,
  issuesReason,
  issueView,
  issueSearch,
  gitBranch,
  branchIssueNumber,
  gitLinks,
  selectedDetail,
  detailLoading = false,
  remoteSlug = null,
  memos = [],
  onOpenMemo,
  onCreateLinkedMemoForIssue,
  onLinkExistingMemoToIssue,
  onUnlinkMemoFromIssue,
  onViewChange,
  onSearchChange,
  onSelectIssue,
  onOpenCreateIssue,
  onOpenEditIssue,
  onOpenCloseIssue,
  onReopenIssue,
  onStartAgentTask,
  onPostComment,
  onJumpToIssueCommits,
  onJumpToTagCommits,
  onJumpToBranchCommits,
}: IssuesTabProps) {
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({});
  const [showAllTimeline, setShowAllTimeline] = useState(false);
  const [memoMenuOpen, setMemoMenuOpen] = useState(false);
  const memoMenuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(memoMenuOpen, memoMenuRef, () => setMemoMenuOpen(false));
  // List and detail scroll separately; the list stays mounted (hidden) under an open issue.
  const listScroll = useScrollMemory(
    `issues:${repoPath ?? ''}:${issueView}`,
    isActive && !selectedDetail,
  );
  const detailScroll = useScrollMemory(
    `issue:${repoPath ?? ''}:${selectedDetail?.number ?? ''}`,
    isActive && Boolean(selectedDetail),
    { onlyCurrentKey: true },
  );

  useEffect(() => {
    setSectionOpen({});
  }, [repoPath]);

  const selectedIssueNumber = selectedDetail?.number;
  useEffect(() => {
    setShowAllTimeline(false);
    setMemoMenuOpen(false);
  }, [selectedIssueNumber]);

  const getLinkedMemosForIssue = (num: number) =>
    findMemosForIssue(memos, { repoPath, remoteSlug, issueNumber: num });

  useEffect(() => {
    const detailContainer = detailScroll.ref.current;
    if (!detailContainer || selectedIssueNumber === undefined) return;
    const onClick = (e: MouseEvent) => handleMarkdownCodeCopyClick(e);
    detailContainer.addEventListener('click', onClick);
    return () => detailContainer.removeEventListener('click', onClick);
  }, [detailScroll.ref, selectedIssueNumber]);

  const grouped = useMemo(
    () =>
      groupIssuesByRelease({
        issues,
        gitIndex: gitLinks,
        branchIssueNumber,
        searchQuery: issueSearch,
      }),
    [issues, gitLinks, branchIssueNumber, issueSearch],
  );

  const flatFiltered = useMemo(() => {
    const q = issueSearch.trim().toLowerCase();
    const list = issues.filter((iss) => {
      const isClosed = String(iss.state).toUpperCase() === 'CLOSED';
      if (issueView === 'open' && isClosed) return false;
      if (!q) return true;
      const link = gitLinks?.issues?.[String(iss.number)] ?? null;
      return (
        String(iss.number).includes(q) ||
        (iss.title || '').toLowerCase().includes(q) ||
        (iss.labels || []).some((l) => l.name.toLowerCase().includes(q)) ||
        (link?.releaseTag || '').toLowerCase().includes(q) ||
        (link?.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
    if (issueView === 'open' && branchIssueNumber !== null && list.length > 1) {
      return [...list].sort((a, b) => {
        const aMatch = a.number === branchIssueNumber ? 0 : 1;
        const bMatch = b.number === branchIssueNumber ? 0 : 1;
        return aMatch - bMatch;
      });
    }
    return list;
  }, [issues, issueView, issueSearch, gitLinks, branchIssueNumber]);

  const issueBodyHtml = useMemo(() => {
    const raw = selectedDetail?.body?.trim();
    if (!raw) return '';
    return renderMarkdownToSafeHtml(raw, { breaks: true, unescapeNewlines: true });
  }, [selectedDetail?.body]);

  const renderSubRepoBar = () =>
    subRepos.length > 0 ? (
      <SubRepoSelector
        subRepos={subRepos}
        selectedRepoPath={selectedSubRepoPath}
        onSelect={onSelectSubRepo}
        showRemoteHint
      />
    ) : null;

  if (!repoPath) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {renderSubRepoBar()}
        <div className="p-4">
          <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            Antigravity에서 프로젝트를 열면 해당 저장소의 GitHub 이슈를 불러옵니다.
          </div>
        </div>
      </div>
    );
  }

  if (!issuesAvailable) {
    const msg =
      issuesReason === 'no_github_remote'
        ? '현재 저장소에 GitHub origin 원격 주소가 연결되어 있지 않습니다.'
        : '현재 열린 폴더가 Git 저장소가 아니어서 GitHub 이슈를 불러올 수 없습니다.';
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {renderSubRepoBar()}
        <div className="p-4">
          <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            {msg}
          </div>
        </div>
      </div>
    );
  }

  const renderDetail = (selectedDetail: GitHubIssue) => {
    const isClosed = String(selectedDetail.state).toUpperCase() === 'CLOSED';
    const isBranchIssue = branchIssueNumber === selectedDetail.number;
    const labels = (selectedDetail.labels || []).map((l) => l.name).filter(Boolean);
    const link = gitLinks?.issues?.[String(selectedDetail.number)] ?? null;
    const linkedBranches = link?.branches || [];
    const linkedCommitCount = link?.commitShas?.length ?? 0;
    const driveLink = gitLinks?.driveLinks?.[String(selectedDetail.number)] ?? null;
    const timeline = buildIssueTimeline({
      link,
      commitsBySha: gitLinks?.commitsBySha,
      tags: gitLinks?.tags,
      driveLink,
    });
    const visibleTimeline = showAllTimeline ? timeline : timeline.slice(0, 8);
    const linkedMemos = getLinkedMemosForIssue(selectedDetail.number);
    const hasAnyLink =
      linkedBranches.length > 0 ||
      Boolean(driveLink) ||
      timeline.length > 0 ||
      linkedMemos.length > 0;

    return (
      <div className="flex flex-col">
        {renderSubRepoBar()}
        <div className="p-3.5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onSelectIssue(null)}
              className="px-1.5"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              목록으로
            </Button>
            <a
              href={safeExternalUrl(selectedDetail.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-[var(--ui-primary)] hover:underline"
            >
              GitHub에서 열기
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="space-y-3 border-b border-[var(--ui-border)] pb-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ui-muted)]">
              <span className="font-mono-code">#{selectedDetail.number}</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ui-fg)]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: isClosed ? 'var(--ui-muted)' : 'var(--ui-ok)' }}
                />
                {isClosed ? 'Closed' : 'Open'}
              </span>
              {isBranchIssue ? (
                <span
                  className="inline-flex items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-primary)]"
                  title={gitBranch ? `현재 브랜치 (${gitBranch})` : '현재 브랜치'}
                >
                  <GitBranch className="h-2.5 w-2.5" />
                  현재 브랜치
                </span>
              ) : null}
              {link?.releaseTag ? (
                <span className="inline-flex items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-1.5 py-[0.5px] font-mono-code text-[10.5px] font-medium text-[var(--ui-warn)]">
                  <Tag className="h-2.5 w-2.5" />
                  {link.releaseTag}
                </span>
              ) : isClosed && linkedCommitCount > 0 ? (
                <span className="inline-flex items-center rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10.5px] font-medium text-[var(--ui-soft)]">
                  미배포
                </span>
              ) : null}
              {labels.length > 0 ? <span>· {labels.join(', ')}</span> : null}
            </div>

            <h2 className="text-[15px] font-semibold leading-snug text-[var(--ui-fg)]">
              {selectedDetail.title}
            </h2>

            <div className="rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-3 text-[13px] leading-relaxed break-keep text-[var(--ui-soft)]">
              {detailLoading && selectedDetail.body === undefined ? (
                <span
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 text-xs text-[var(--ui-muted)]"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  본문 및 코멘트를 불러오는 중…
                </span>
              ) : issueBodyHtml ? (
                <div
                  className="markdown-preview markdown-preview-compact"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML from renderMarkdownToSafeHtml, which escapes the source and allows only safe tags and URLs
                  dangerouslySetInnerHTML={{ __html: issueBodyHtml }}
                />
              ) : (
                <span className="text-[var(--ui-muted)]">(본문 없음)</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => onStartAgentTask(selectedDetail)}
              >
                <Sparkles className="h-3.5 w-3.5" />이 이슈로 새 대화
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenEditIssue(selectedDetail)}
              >
                <Pencil className="h-3.5 w-3.5" />
                수정
              </Button>
              {isClosed ? (
                <Button
                  type="button"
                  variant="confirm"
                  size="sm"
                  onClick={() => onReopenIssue(selectedDetail.number)}
                >
                  Reopen
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => onOpenCloseIssue(selectedDetail.number)}
                >
                  Close
                </Button>
              )}
            </div>
          </div>

          {/* Linked Resources & Timeline */}
          <div className="space-y-3 border-b border-[var(--ui-border)] pb-4">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--ui-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                연결 리소스 & 타임라인
                {timeline.length > 0 ? (
                  <span className="font-mono-code tabular text-[11px]">({timeline.length})</span>
                ) : null}
              </span>
              {linkedCommitCount > 0 ? (
                <button
                  type="button"
                  onClick={() => onJumpToIssueCommits(selectedDetail.number)}
                  className="text-xs font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
                >
                  Graph에서 보기 →
                </button>
              ) : null}
            </div>

            {onCreateLinkedMemoForIssue ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ui-muted)]">
                    <StickyNote className="h-3 w-3 text-[var(--ui-warn)]" />
                    연결된 메모 ({linkedMemos.length})
                  </span>
                  <div ref={memoMenuRef} className="relative">
                    <button
                      type="button"
                      aria-expanded={memoMenuOpen}
                      onClick={() => setMemoMenuOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ui-soft)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      메모 연결
                    </button>
                    {memoMenuOpen ? (
                      <div
                        role="dialog"
                        aria-label="이슈 메모 연결"
                        className="absolute right-0 top-full z-40 mt-1 w-60 rounded-lg border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-2 text-xs shadow-lg space-y-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setMemoMenuOpen(false);
                            onCreateLinkedMemoForIssue(selectedDetail);
                          }}
                          className="flex w-full items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--ui-primary)] hover:brightness-105 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />이 이슈로 새 메모 작성
                        </button>
                        {onLinkExistingMemoToIssue && memos.length > 0 ? (
                          <div className="max-h-40 space-y-0.5 overflow-y-auto border-t border-[var(--ui-border)] pt-1.5">
                            <div className="px-1 text-[10.5px] font-medium text-[var(--ui-muted)]">
                              기존 메모 연결
                            </div>
                            {memos.map((m) => {
                              const alreadyLinked = linkedMemos.some((lm) => lm.id === m.id);
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  disabled={alreadyLinked}
                                  onClick={() => {
                                    setMemoMenuOpen(false);
                                    onLinkExistingMemoToIssue(m.id, selectedDetail);
                                  }}
                                  className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11.5px] hover:bg-[var(--ui-hover)] disabled:opacity-50 cursor-pointer disabled:cursor-default"
                                >
                                  {m.pinned ? (
                                    <Pin className="h-3 w-3 shrink-0 text-[var(--ui-primary)]" />
                                  ) : (
                                    <StickyNote className="h-3 w-3 shrink-0 text-[var(--ui-muted)]" />
                                  )}
                                  <span className="truncate flex-1">{m.title}</span>
                                  {alreadyLinked ? (
                                    <span className="shrink-0 text-[10px] text-[var(--ui-primary)]">
                                      연결됨
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
                {linkedMemos.length > 0 ? (
                  <ul className="divide-y divide-[var(--ui-border)] overflow-hidden rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)]">
                    {linkedMemos.map((m) => {
                      const snippet = m.content.replace(/\s+/g, ' ').trim();
                      return (
                        <li key={m.id} className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() => onOpenMemo?.(m.id)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--ui-primary)] cursor-pointer"
                          >
                            {m.pinned ? (
                              <Pin className="h-3 w-3 shrink-0 text-[var(--ui-primary)]" />
                            ) : (
                              <StickyNote className="h-3 w-3 shrink-0 text-[var(--ui-warn)]" />
                            )}
                            <span className="shrink-0 font-medium text-[var(--ui-fg)]">
                              {m.title}
                            </span>
                            {snippet ? (
                              <span className="truncate text-[11px] text-[var(--ui-muted)]">
                                {snippet}
                              </span>
                            ) : null}
                          </button>
                          {onUnlinkMemoFromIssue ? (
                            <button
                              type="button"
                              aria-label={`${m.title} 연결 해제`}
                              onClick={() => onUnlinkMemoFromIssue(m.id, selectedDetail.number)}
                              className="rounded p-1 text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-bad)] cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {linkedBranches.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {linkedBranches.map((b) => (
                  <button
                    key={`${b.scope}:${b.name}`}
                    type="button"
                    onClick={() => onJumpToBranchCommits(b.name, selectedDetail.number)}
                    title={
                      b.upstream
                        ? `${b.name} (${b.upstream} 기준 +${b.ahead} / -${b.behind}${b.gone ? ', 원격 삭제됨' : ''})`
                        : b.name
                    }
                    className={`inline-flex max-w-full items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                      b.isHead
                        ? 'border-[color-mix(in_srgb,var(--ui-primary)_40%,transparent)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)] hover:brightness-105'
                        : 'border-[var(--ui-border-strong)] bg-[var(--ui-card)] text-[var(--ui-fg)] hover:border-[var(--ui-primary)] hover:bg-[var(--ui-hover)]'
                    }`}
                  >
                    <GitBranch className="h-3 w-3 shrink-0" />
                    <span className="font-mono-code max-w-[180px] truncate">{b.name}</span>
                    {b.isHead ? (
                      <span className="rounded bg-[var(--ui-card)] px-1 py-[0.5px] text-[9.5px] font-semibold leading-none text-[var(--ui-primary)]">
                        HEAD
                      </span>
                    ) : b.scope === 'remote' ? (
                      <span className="rounded bg-[var(--ui-subtle)] px-1 py-[0.5px] text-[9.5px] leading-none text-[var(--ui-muted)]">
                        원격
                      </span>
                    ) : null}
                    {b.gone ? (
                      <span className="font-mono-code text-[10px] text-[var(--ui-bad)]">gone</span>
                    ) : b.ahead > 0 || b.behind > 0 ? (
                      <span className="font-mono-code tabular inline-flex items-center gap-0.5 text-[10px]">
                        {b.ahead > 0 ? (
                          <span className="text-[var(--ui-ok)]">+{b.ahead}</span>
                        ) : null}
                        {b.behind > 0 ? (
                          <span className="text-[var(--ui-warn)]">-{b.behind}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}

            {driveLink ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)] px-2.5 py-2 text-xs">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <FileText
                    className={`h-3.5 w-3.5 shrink-0 ${
                      driveLink.completed ? 'text-[var(--ui-ok)]' : 'text-[var(--ui-primary)]'
                    }`}
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-[var(--ui-fg)]"
                    title={driveLink.fileName}
                  >
                    {driveLink.fileName}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${
                      driveLink.completed
                        ? 'border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] text-[var(--ui-ok)]'
                        : 'border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-soft)]'
                    }`}
                  >
                    {driveLink.completed ? '완료' : '연동됨'}
                  </span>
                </div>
                <a
                  href={safeExternalUrl(driveLink.driveUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--ui-primary)] hover:underline"
                >
                  열기
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            ) : null}

            {timeline.length > 0 ? (
              <div className="overflow-hidden rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)]">
                <ul className="relative divide-y divide-[var(--ui-border)]">
                  {visibleTimeline.map((event) => {
                    if (event.kind === 'commit') {
                      return (
                        <li key={event.id}>
                          <button
                            type="button"
                            onClick={() => onJumpToIssueCommits(selectedDetail.number, event.sha)}
                            className="flex w-full items-start gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
                          >
                            <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ui-primary)]" />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono-code shrink-0 text-[11px] text-[var(--ui-primary)]">
                                  {event.shortSha}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[var(--ui-fg)]">
                                  {event.subject}
                                </span>
                              </div>
                              {event.tag || event.branches.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  {event.tag ? (
                                    <span className="font-mono-code rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-1 py-[0.5px] text-[10px] text-[var(--ui-warn)]">
                                      {event.tag}
                                    </span>
                                  ) : null}
                                  {event.branches.slice(0, 2).map((b) => (
                                    <span
                                      key={`${b.scope}:${b.name}`}
                                      className="font-mono-code inline-flex items-center gap-0.5 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1 py-[0.5px] text-[10px] text-[var(--ui-soft)]"
                                    >
                                      <GitBranch className="h-2.5 w-2.5" />
                                      {b.name}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                            {event.timestamp ? (
                              <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                                {formatShortTime(event.timestamp)}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    }
                    if (event.kind === 'branch') {
                      const b = event.branch;
                      return (
                        <li key={event.id}>
                          <button
                            type="button"
                            onClick={() => onJumpToBranchCommits(b.name, selectedDetail.number)}
                            className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
                          >
                            <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--ui-ok)]" />
                            <span className="font-mono-code min-w-0 flex-1 truncate text-[var(--ui-fg)]">
                              {b.name}
                            </span>
                            <span className="shrink-0 text-[10.5px] text-[var(--ui-muted)]">
                              {b.scope === 'remote' ? '원격 브랜치' : '브랜치'}
                            </span>
                            {event.timestamp ? (
                              <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                                {formatShortTime(event.timestamp)}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    }
                    if (event.kind === 'release') {
                      return (
                        <li key={event.id}>
                          <button
                            type="button"
                            onClick={() => onJumpToTagCommits(event.tagName, event.prevTag, false)}
                            className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--ui-hover)] cursor-pointer"
                          >
                            <Tag className="h-3.5 w-3.5 shrink-0 text-[var(--ui-warn)]" />
                            <span className="min-w-0 flex-1 truncate text-[var(--ui-fg)]">
                              릴리즈 태그{' '}
                              <span className="font-mono-code font-medium">{event.tagName}</span>
                            </span>
                            {event.timestamp ? (
                              <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                                {formatShortTime(event.timestamp)}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    }
                    return (
                      <li key={event.id}>
                        <a
                          href={safeExternalUrl(event.driveLink.driveUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--ui-hover)]"
                        >
                          <FileText
                            className={`h-3.5 w-3.5 shrink-0 ${
                              event.driveLink.completed
                                ? 'text-[var(--ui-ok)]'
                                : 'text-[var(--ui-primary)]'
                            }`}
                          />
                          <span className="min-w-0 flex-1 truncate text-[var(--ui-fg)]">
                            {event.driveLink.completed ? 'Drive 문서 완료' : 'Drive 문서 연동'} ·{' '}
                            {event.driveLink.fileName}
                          </span>
                          {event.timestamp ? (
                            <span className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                              {formatShortTime(event.timestamp)}
                            </span>
                          ) : null}
                        </a>
                      </li>
                    );
                  })}
                </ul>
                {timeline.length > 8 ? (
                  <button
                    type="button"
                    onClick={() => setShowAllTimeline((prev) => !prev)}
                    className="w-full border-t border-[var(--ui-border)] px-2.5 py-1.5 text-center text-[11.5px] font-medium text-[var(--ui-primary)] hover:bg-[var(--ui-hover)] cursor-pointer"
                  >
                    {showAllTimeline ? '접기' : `전체 ${timeline.length}개 항목 보기`}
                  </button>
                ) : null}
              </div>
            ) : !hasAnyLink ? (
              <div className="text-xs text-[var(--ui-muted)]">
                이 이슈(#{selectedDetail.number})에 연결된 브랜치·커밋·문서가 아직 없습니다.
              </div>
            ) : null}
          </div>

          {/* Comments */}
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ui-muted)]">
              <span>코멘트 ({selectedDetail.comments?.length ?? 0})</span>
              {detailLoading && selectedDetail.body !== undefined ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-label="코멘트 불러오는 중" />
              ) : null}
            </div>

            {(selectedDetail.comments || []).length > 0 ? (
              <div className="divide-y divide-[var(--ui-border)] border-y border-[var(--ui-border)]">
                {(selectedDetail.comments || []).map((c, idx) => (
                  <div key={`${c.createdAt || idx}`} className="py-2.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-[var(--ui-muted)]">
                      <span className="font-medium text-[var(--ui-fg)]">
                        {c.author?.login || 'user'}
                      </span>
                      <span className="tabular">{formatShortTime(c.createdAt)}</span>
                    </div>
                    {c.body?.trim() ? (
                      <div
                        className="markdown-preview markdown-preview-compact"
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: HTML from renderMarkdownToSafeHtml, which escapes the source and allows only safe tags and URLs
                        dangerouslySetInnerHTML={{
                          __html: renderMarkdownToSafeHtml(c.body, {
                            breaks: true,
                            unescapeNewlines: true,
                          }),
                        }}
                      />
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div className="space-y-2">
              <Textarea
                rows={2}
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="이슈에 남길 코멘트를 입력하세요"
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={submittingComment || !commentText.trim()}
                  onClick={async () => {
                    const text = commentText.trim();
                    if (!text) return;
                    setSubmittingComment(true);
                    try {
                      await onPostComment(selectedDetail.number, text);
                      setCommentText('');
                    } finally {
                      setSubmittingComment(false);
                    }
                  }}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  코멘트 등록
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const query = issueSearch.trim();
  const getDefaultOpen = (key: string) => key === 'open' || key === 'unreleased';
  const isSectionOpen = (key: string) => (query ? true : (sectionOpen[key] ?? getDefaultOpen(key)));
  const toggleSection = (key: string) =>
    setSectionOpen((prev) => ({ ...prev, [key]: !(prev[key] ?? getDefaultOpen(key)) }));

  const unreleasedCommitCount = gitLinks?.unreleasedCommitCount ?? 0;
  const showOpenSection = grouped.openIssues.length > 0 || !query;
  const showUnreleasedSection =
    grouped.unreleasedIssues.length > 0 || (!query && unreleasedCommitCount > 0);
  const hasAnyReleaseSection =
    grouped.openIssues.length > 0 ||
    showUnreleasedSection ||
    grouped.tagGroups.length > 0 ||
    grouped.untaggedIssues.length > 0;

  const visibleSectionKeys: string[] = [];
  if (showOpenSection) visibleSectionKeys.push('open');
  if (showUnreleasedSection) visibleSectionKeys.push('unreleased');
  for (const group of grouped.tagGroups) {
    visibleSectionKeys.push(`tag:${group.tag.name}`);
  }
  if (grouped.untaggedIssues.length > 0) visibleSectionKeys.push('untagged');

  const allSectionsExpanded =
    visibleSectionKeys.length > 0 && visibleSectionKeys.every((k) => isSectionOpen(k));
  const toggleAllSections = () => {
    const nextOpen = !allSectionsExpanded;
    setSectionOpen((prev) => {
      const next = { ...prev };
      for (const k of visibleSectionKeys) {
        next[k] = nextOpen;
      }
      return next;
    });
  };

  return (
    <>
      {selectedDetail ? (
        <div
          ref={detailScroll.ref}
          onScroll={detailScroll.onScroll}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {renderDetail(selectedDetail)}
        </div>
      ) : null}
      <div
        ref={listScroll.ref}
        onScroll={listScroll.onScroll}
        className={selectedDetail ? 'hidden' : 'min-h-0 flex-1 overflow-y-auto'}
        aria-hidden={selectedDetail ? true : undefined}
      >
        <div className="flex flex-col">
          {renderSubRepoBar()}
          {/* Compact Toolbar */}
          <div className="space-y-2 border-b border-[var(--ui-border)] px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div
                role="group"
                aria-label="이슈 보기 방식"
                className="inline-flex rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5 text-xs"
              >
                {(
                  [
                    { key: 'open', label: '오픈' },
                    { key: 'releases', label: '버전별' },
                    { key: 'all', label: '모두' },
                  ] as const
                ).map((opt) => {
                  const selected = issueView === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onViewChange(opt.key)}
                      className={`rounded px-2.5 py-1 transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {issueView === 'releases' && hasAnyReleaseSection && !query ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={toggleAllSections}
                    className="shrink-0 text-xs"
                  >
                    {allSectionsExpanded ? (
                      <>
                        <ChevronsDownUp className="h-3.5 w-3.5" />
                        모두 접기
                      </>
                    ) : (
                      <>
                        <ChevronsUpDown className="h-3.5 w-3.5" />
                        모두 펼치기
                      </>
                    )}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={onOpenCreateIssue}
                  title="새 이슈 등록"
                  aria-label="새 이슈 등록"
                  className="shrink-0 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />새 이슈
                </Button>
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ui-muted)]" />
              <Input
                type="search"
                value={issueSearch}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="이슈 번호, 제목, 라벨, 버전 태그 검색…"
                aria-label="이슈 검색"
                className="pl-8"
              />
            </div>
          </div>

          {/* Body */}
          {issuesLoading && issues.length === 0 ? (
            <div className="p-4">
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-2 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>GitHub 이슈를 불러오는 중…</span>
              </div>
            </div>
          ) : issueView === 'releases' ? (
            !hasAnyReleaseSection ? (
              <div className="p-4">
                <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                  표시할 GitHub 이슈가 없습니다.
                </div>
              </div>
            ) : (
              <div className="flex flex-col">
                {/* 1. 진행 중 (Open) */}
                {showOpenSection && (
                  <Collapsible
                    open={isSectionOpen('open')}
                    onOpenChange={() => toggleSection('open')}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs">
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-[var(--ui-fg)] hover:opacity-90 cursor-pointer"
                        >
                          {isSectionOpen('open') ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                          )}
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: 'var(--ui-ok)' }}
                          />
                          <span>진행 중</span>
                          <span className="font-mono-code tabular text-[11px] text-[var(--ui-muted)]">
                            {grouped.openIssues.length}
                          </span>
                        </button>
                      </CollapsibleTrigger>
                    </div>
                    <CollapsibleContent>
                      {grouped.openIssues.length > 0 ? (
                        <ul className="divide-y divide-[var(--ui-border)] border-b border-[var(--ui-border)]">
                          {grouped.openIssues.map((issue) => (
                            <li key={issue.number}>
                              <IssueRow
                                issue={issue}
                                isBranchIssue={branchIssueNumber === issue.number}
                                gitBranch={gitBranch}
                                link={gitLinks?.issues?.[String(issue.number)] ?? null}
                                driveLink={gitLinks?.driveLinks?.[String(issue.number)] ?? null}
                                memoCount={getLinkedMemosForIssue(issue.number).length}
                                showReleaseBadge={false}
                                onSelectIssue={(num) => onSelectIssue(num)}
                                onJumpToIssueCommits={onJumpToIssueCommits}
                              />
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="border-b border-[var(--ui-border)] px-3.5 py-2.5 text-xs text-[var(--ui-muted)]">
                          열려 있는 이슈가 없습니다.
                        </div>
                      )}
                    </CollapsibleContent>
                  </Collapsible>
                )}

                {/* 2. 미배포 */}
                {showUnreleasedSection ? (
                  <Collapsible
                    open={isSectionOpen('unreleased')}
                    onOpenChange={() => toggleSection('unreleased')}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs">
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-[var(--ui-fg)] hover:opacity-90 cursor-pointer"
                        >
                          {isSectionOpen('unreleased') ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                          )}
                          <span>미배포</span>
                          <span className="font-mono-code tabular text-[11px] text-[var(--ui-muted)]">
                            {grouped.unreleasedIssues.length}
                          </span>
                        </button>
                      </CollapsibleTrigger>
                      {unreleasedCommitCount > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            onJumpToTagCommits('미배포', gitLinks?.tags?.[0]?.name ?? null, true)
                          }
                          className="font-mono-code tabular shrink-0 text-[11px] font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
                        >
                          커밋 {unreleasedCommitCount} →
                        </button>
                      ) : null}
                    </div>
                    <CollapsibleContent>
                      {grouped.unreleasedIssues.length > 0 ? (
                        <ul className="divide-y divide-[var(--ui-border)] border-b border-[var(--ui-border)]">
                          {grouped.unreleasedIssues.map((issue) => (
                            <li key={issue.number}>
                              <IssueRow
                                issue={issue}
                                isBranchIssue={branchIssueNumber === issue.number}
                                gitBranch={gitBranch}
                                link={gitLinks?.issues?.[String(issue.number)] ?? null}
                                driveLink={gitLinks?.driveLinks?.[String(issue.number)] ?? null}
                                memoCount={getLinkedMemosForIssue(issue.number).length}
                                showReleaseBadge={false}
                                onSelectIssue={(num) => onSelectIssue(num)}
                                onJumpToIssueCommits={onJumpToIssueCommits}
                              />
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="border-b border-[var(--ui-border)] px-3.5 py-2.5 text-xs text-[var(--ui-muted)]">
                          연결된 미배포 완료 이슈 없음
                        </div>
                      )}
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}

                {/* 3. 버전 태그별 섹션 */}
                {grouped.tagGroups.map((group) => {
                  const key = `tag:${group.tag.name}`;
                  const open = isSectionOpen(key);
                  return (
                    <Collapsible
                      key={group.tag.name}
                      open={open}
                      onOpenChange={() => toggleSection(key)}
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs">
                        <CollapsibleTrigger asChild>
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:opacity-90 cursor-pointer"
                          >
                            {open ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                            )}
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[color-mix(in_srgb,var(--ui-warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_10%,transparent)] px-1.5 py-[0.5px] font-mono-code text-[11px] font-medium text-[var(--ui-warn)]">
                              <Tag className="h-2.5 w-2.5" />
                              {group.tag.name}
                            </span>
                            {group.tag.date ? (
                              <span className="tabular truncate text-[11px] text-[var(--ui-muted)]">
                                {formatShortTime(group.tag.date)}
                              </span>
                            ) : null}
                            <span className="font-mono-code tabular shrink-0 text-[11px] text-[var(--ui-muted)]">
                              · 이슈 {group.issues.length}
                            </span>
                          </button>
                        </CollapsibleTrigger>
                        {group.tag.commitCount > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              onJumpToTagCommits(group.tag.name, group.tag.prevTag, false)
                            }
                            className="font-mono-code tabular shrink-0 text-[11px] font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
                          >
                            커밋 {group.tag.commitCount} →
                          </button>
                        ) : null}
                      </div>
                      <CollapsibleContent>
                        {group.issues.length > 0 ? (
                          <ul className="divide-y divide-[var(--ui-border)] border-b border-[var(--ui-border)]">
                            {group.issues.map((issue) => (
                              <li key={issue.number}>
                                <IssueRow
                                  issue={issue}
                                  isBranchIssue={branchIssueNumber === issue.number}
                                  gitBranch={gitBranch}
                                  link={gitLinks?.issues?.[String(issue.number)] ?? null}
                                  driveLink={gitLinks?.driveLinks?.[String(issue.number)] ?? null}
                                  memoCount={getLinkedMemosForIssue(issue.number).length}
                                  showReleaseBadge={false}
                                  onSelectIssue={(num) => onSelectIssue(num)}
                                  onJumpToIssueCommits={onJumpToIssueCommits}
                                />
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div className="border-b border-[var(--ui-border)] px-3.5 py-2.5 text-xs text-[var(--ui-muted)]">
                            연결된 이슈 없음
                          </div>
                        )}
                      </CollapsibleContent>
                    </Collapsible>
                  );
                })}

                {/* 4. 태그 미분류 */}
                {grouped.untaggedIssues.length > 0 ? (
                  <Collapsible
                    open={isSectionOpen('untagged')}
                    onOpenChange={() => toggleSection('untagged')}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-section-bg)] px-3.5 py-1.5 text-xs">
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          title="커밋·브랜치에 #번호가 연결되지 않은 완료 이슈"
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-[var(--ui-muted)] hover:text-[var(--ui-fg)] cursor-pointer"
                        >
                          {isSectionOpen('untagged') ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span>태그 미분류</span>
                          <span className="font-mono-code tabular text-[11px]">
                            {grouped.untaggedIssues.length}
                          </span>
                        </button>
                      </CollapsibleTrigger>
                    </div>
                    <CollapsibleContent>
                      <ul className="divide-y divide-[var(--ui-border)] border-b border-[var(--ui-border)]">
                        {grouped.untaggedIssues.map((issue) => (
                          <li key={issue.number}>
                            <IssueRow
                              issue={issue}
                              isBranchIssue={branchIssueNumber === issue.number}
                              gitBranch={gitBranch}
                              link={null}
                              driveLink={gitLinks?.driveLinks?.[String(issue.number)] ?? null}
                              showReleaseBadge={false}
                              onSelectIssue={(num) => onSelectIssue(num)}
                              onJumpToIssueCommits={onJumpToIssueCommits}
                            />
                          </li>
                        ))}
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}
              </div>
            )
          ) : flatFiltered.length === 0 ? (
            <div className="p-4">
              <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                표시할 GitHub 이슈가 없습니다.
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--ui-border)]">
              {flatFiltered.map((issue) => (
                <li key={issue.number}>
                  <IssueRow
                    issue={issue}
                    isBranchIssue={branchIssueNumber === issue.number}
                    gitBranch={gitBranch}
                    link={gitLinks?.issues?.[String(issue.number)] ?? null}
                    driveLink={gitLinks?.driveLinks?.[String(issue.number)] ?? null}
                    memoCount={getLinkedMemosForIssue(issue.number).length}
                    showReleaseBadge={true}
                    onSelectIssue={(num) => onSelectIssue(num)}
                    onJumpToIssueCommits={onJumpToIssueCommits}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
