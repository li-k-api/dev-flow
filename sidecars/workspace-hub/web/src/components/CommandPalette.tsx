import {
  CircleDot,
  FileCode2,
  FileText,
  Folder,
  GitCommitHorizontal,
  Loader2,
  Search,
  StickyNote,
  Zap,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { apiFetch } from '@/lib/sidecar';
import type {
  ChangedFileSummary,
  FileContentSearchMatch,
  FileContentSearchResponse,
  FileSearchResponse,
  FileSearchResult,
  GitGraphCommit,
  GitGraphResponse,
  GitHubIssue,
  MemoNote,
} from '@/types';

type PaletteCategory = 'all' | 'files' | 'content' | 'issues' | 'memos' | 'commits' | 'actions';

export interface PaletteQuickAction {
  id: string;
  title: string;
  subtitle: string;
  keywords?: string[];
  badge?: string;
  icon?: ReactNode;
  onSelect: () => void;
}

const CATEGORY_OPTIONS: Array<{ id: PaletteCategory; label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'files', label: '파일' },
  { id: 'content', label: '본문' },
  { id: 'issues', label: '이슈' },
  { id: 'memos', label: '메모' },
  { id: 'commits', label: '커밋' },
  { id: 'actions', label: '실행' },
];

type PaletteItem =
  | {
      id: string;
      category: 'actions';
      title: string;
      subtitle: string;
      badge?: string;
      icon?: ReactNode;
      onSelect: () => void;
    }
  | {
      id: string;
      category: 'files';
      title: string;
      subtitle: string;
      badge?: string;
      isDir?: boolean;
      path: string;
    }
  | {
      id: string;
      category: 'content';
      title: string;
      subtitle: string;
      line: number;
      preview: string;
      matchStart: number;
      matchEnd: number;
      path: string;
    }
  | {
      id: string;
      category: 'issues';
      title: string;
      subtitle: string;
      issueNumber: number;
      state: string;
    }
  | {
      id: string;
      category: 'memos';
      title: string;
      subtitle: string;
      memoId: string;
    }
  | {
      id: string;
      category: 'commits';
      title: string;
      subtitle: string;
      shortSha: string;
      sha: string;
    };

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoPath: string | null;
  gitRepoPath: string | null;
  isGitRepo: boolean;
  canJumpToIssue: boolean;
  includeIgnored: boolean;
  changedFiles: ChangedFileSummary[];
  recentFiles: string[];
  issues: GitHubIssue[];
  issuesLoaded: boolean;
  memos: MemoNote[];
  onEnsureIssuesLoaded: () => void;
  commits: GitGraphCommit[];
  quickActions?: PaletteQuickAction[];
  onSelectFile: (path: string, line?: number) => void;
  onSelectIssue: (issueNumber: number) => void;
  onSelectMemo: (memoId: string) => void;
  onSelectCommit: (sha: string) => void;
}

const SECTION_LABELS: Record<Exclude<PaletteCategory, 'all'>, string> = {
  files: '파일',
  content: '본문 검색',
  issues: '이슈',
  memos: '메모',
  commits: '최근 커밋',
  actions: '빠른 실행',
};

function getBaseName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function makeMemoSnippet(content: string, query: string): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (!clean) return '빈 메모';
  if (!query) return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
  const start = Math.max(0, idx - 24);
  const end = Math.min(clean.length, idx + query.length + 52);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export function CommandPalette({
  open,
  onOpenChange,
  repoPath,
  gitRepoPath,
  isGitRepo,
  canJumpToIssue,
  includeIgnored,
  changedFiles,
  recentFiles,
  issues,
  issuesLoaded,
  memos,
  onEnsureIssuesLoaded,
  commits,
  quickActions = [],
  onSelectFile,
  onSelectIssue,
  onSelectMemo,
  onSelectCommit,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<PaletteCategory>('all');
  const [activeIndex, setActiveIndex] = useState(0);

  const [fileResults, setFileResults] = useState<FileSearchResult[]>([]);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileTruncated, setFileTruncated] = useState(false);

  const [contentResults, setContentResults] = useState<FileContentSearchMatch[]>([]);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentTruncated, setContentTruncated] = useState(false);

  const [fetchedCommits, setFetchedCommits] = useState<GitGraphCommit[]>([]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const fileReqSeqRef = useRef(0);
  const contentReqSeqRef = useRef(0);
  const listboxId = useId();
  const trimmedQuery = query.trim();
  const queryLower = trimmedQuery.toLowerCase();

  // Reset transient state and hydrate memos/commits/issues when opened
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('all');
    setActiveIndex(0);
    setFileResults([]);
    setFileTruncated(false);
    setContentResults([]);
    setContentTruncated(false);

    if (canJumpToIssue && !issuesLoaded) {
      onEnsureIssuesLoaded();
    }

    let cancelled = false;
    if (isGitRepo && gitRepoPath && commits.length === 0) {
      const qs = new URLSearchParams({ repoPath: gitRepoPath, scope: 'all', limit: '50' });
      void apiFetch<GitGraphResponse>(`/api/git/graph?${qs.toString()}`)
        .then((data) => {
          if (!cancelled && data.available && Array.isArray(data.commits)) {
            setFetchedCommits(data.commits);
          }
        })
        .catch(() => {
          // Ignore transient commit fetch error
        });
    } else {
      setFetchedCommits([]);
    }

    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    canJumpToIssue,
    issuesLoaded,
    onEnsureIssuesLoaded,
    isGitRepo,
    gitRepoPath,
    commits.length,
  ]);

  // Debounced file name/path search
  useEffect(() => {
    if (!open || !repoPath || !trimmedQuery || (category !== 'all' && category !== 'files')) {
      fileReqSeqRef.current += 1;
      setFileLoading(false);
      if (!trimmedQuery) {
        setFileResults([]);
        setFileTruncated(false);
      }
      return;
    }

    const seq = ++fileReqSeqRef.current;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setFileLoading(true);
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({
        repoPath,
        q: trimmedQuery,
        includeIgnored: includeIgnored ? '1' : '0',
        limit: '15',
      });
      void apiFetch<FileSearchResponse>(
        `/api/files/search?${qs.toString()}`,
        controller ? { signal: controller.signal } : {},
      )
        .then((data) => {
          if (seq !== fileReqSeqRef.current) return;
          setFileResults(data.results || []);
          setFileTruncated(Boolean(data.truncated));
        })
        .catch(() => {
          if (seq !== fileReqSeqRef.current) return;
          setFileResults([]);
          setFileTruncated(false);
        })
        .finally(() => {
          if (seq === fileReqSeqRef.current) setFileLoading(false);
        });
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [open, repoPath, trimmedQuery, category, includeIgnored]);

  // Debounced workspace content search (minimum 2 chars)
  useEffect(() => {
    if (
      !open ||
      !repoPath ||
      trimmedQuery.length < 2 ||
      (category !== 'all' && category !== 'content')
    ) {
      contentReqSeqRef.current += 1;
      setContentLoading(false);
      if (trimmedQuery.length < 2) {
        setContentResults([]);
        setContentTruncated(false);
      }
      return;
    }

    const seq = ++contentReqSeqRef.current;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setContentLoading(true);
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({
        repoPath,
        q: trimmedQuery,
        includeIgnored: includeIgnored ? '1' : '0',
        limit: '30',
      });
      void apiFetch<FileContentSearchResponse>(
        `/api/files/search-content?${qs.toString()}`,
        controller ? { signal: controller.signal } : {},
      )
        .then((data) => {
          if (seq !== contentReqSeqRef.current) return;
          setContentResults(data.results || []);
          setContentTruncated(Boolean(data.truncated));
        })
        .catch(() => {
          if (seq !== contentReqSeqRef.current) return;
          setContentResults([]);
          setContentTruncated(false);
        })
        .finally(() => {
          if (seq === contentReqSeqRef.current) setContentLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [open, repoPath, trimmedQuery, category, includeIgnored]);

  const effectiveCommits = commits.length > 0 ? commits : fetchedCommits;

  const sections = useMemo(() => {
    const out: Array<{ category: Exclude<PaletteCategory, 'all'>; items: PaletteItem[] }> = [];

    // Files
    if (category === 'all' || category === 'files') {
      const items: PaletteItem[] = [];
      if (!trimmedQuery) {
        const seen = new Set<string>();
        for (const f of changedFiles.slice(0, 6)) {
          if (seen.has(f.path)) continue;
          seen.add(f.path);
          items.push({
            id: `file:${f.path}`,
            category: 'files',
            title: getBaseName(f.path),
            subtitle: f.path,
            badge: f.status,
            path: f.path,
          });
        }
        for (const path of recentFiles.slice(0, 6)) {
          if (seen.has(path) || items.length >= 8) continue;
          seen.add(path);
          items.push({
            id: `file:recent:${path}`,
            category: 'files',
            title: getBaseName(path),
            subtitle: path,
            badge: '최근',
            path,
          });
        }
      } else {
        for (const r of fileResults) {
          if (r.type === 'dir') continue;
          items.push({
            id: `file:${r.path}`,
            category: 'files',
            title: r.name,
            subtitle: r.path,
            badge: r.status ?? undefined,
            isDir: false,
            path: r.path,
          });
        }
      }
      if (items.length > 0) out.push({ category: 'files', items });
    }

    // Content matches
    if ((category === 'all' || category === 'content') && trimmedQuery.length >= 2) {
      const items: PaletteItem[] = contentResults.map((m, idx) => ({
        id: `content:${m.path}:${m.line}:${idx}`,
        category: 'content',
        title: m.name,
        subtitle: m.path,
        line: m.line,
        preview: m.preview,
        matchStart: m.matchStart,
        matchEnd: m.matchEnd,
        path: m.path,
      }));
      if (items.length > 0) out.push({ category: 'content', items });
    }

    // Issues
    if ((category === 'all' || category === 'issues') && canJumpToIssue) {
      const matched = issues
        .filter((issue) => {
          if (!queryLower) return String(issue.state).toUpperCase() !== 'CLOSED';
          const numMatch =
            `#${issue.number}`.includes(queryLower) || String(issue.number).includes(queryLower);
          if (numMatch) return true;
          if ((issue.title || '').toLowerCase().includes(queryLower)) return true;
          return (issue.labels || []).some((l) =>
            (l.name || '').toLowerCase().includes(queryLower),
          );
        })
        .slice(0, category === 'issues' ? 20 : 6);
      if (matched.length > 0) {
        out.push({
          category: 'issues',
          items: matched.map((issue) => ({
            id: `issue:${issue.number}`,
            category: 'issues',
            title: `#${issue.number} ${issue.title}`,
            subtitle:
              (issue.labels || []).map((l) => l.name).join(', ') ||
              (String(issue.state).toUpperCase() === 'CLOSED' ? '닫힘' : '열림'),
            issueNumber: issue.number,
            state: String(issue.state).toUpperCase(),
          })),
        });
      }
    }

    // Memos
    if (category === 'all' || category === 'memos') {
      const matched = memos
        .filter((m) => {
          if (!queryLower) return true;
          if (m.title.toLowerCase().includes(queryLower)) return true;
          if (m.content.toLowerCase().includes(queryLower)) return true;
          if ((m.links?.files || []).some((fl) => fl.path.toLowerCase().includes(queryLower))) {
            return true;
          }
          if (
            (m.links?.issues || []).some(
              (il) =>
                `#${il.number}`.includes(queryLower) ||
                String(il.number).includes(queryLower) ||
                (il.titleSnapshot || '').toLowerCase().includes(queryLower),
            )
          ) {
            return true;
          }
          return false;
        })
        .slice(0, category === 'memos' ? 20 : 5);
      if (matched.length > 0) {
        out.push({
          category: 'memos',
          items: matched.map((m) => {
            const linkCount = (m.links?.files?.length ?? 0) + (m.links?.issues?.length ?? 0);
            const prefix = `${m.pinned ? '고정 · ' : ''}${linkCount > 0 ? `연결 ${linkCount} · ` : ''}`;
            return {
              id: `memo:${m.id}`,
              category: 'memos',
              title: m.title,
              subtitle: `${prefix}${makeMemoSnippet(m.content, trimmedQuery)}`,
              memoId: m.id,
            };
          }),
        });
      }
    }

    // Commits
    if ((category === 'all' || category === 'commits') && isGitRepo) {
      const matched = effectiveCommits
        .filter((c) => {
          if (!queryLower) return true;
          return (
            c.subject.toLowerCase().includes(queryLower) ||
            c.shortSha.toLowerCase().includes(queryLower) ||
            c.sha.toLowerCase().includes(queryLower) ||
            c.authorName.toLowerCase().includes(queryLower) ||
            (c.refs || []).some((r) => r.name.toLowerCase().includes(queryLower))
          );
        })
        .slice(0, category === 'commits' ? 20 : 6);
      if (matched.length > 0) {
        out.push({
          category: 'commits',
          items: matched.map((c) => ({
            id: `commit:${c.sha}`,
            category: 'commits',
            title: c.subject,
            subtitle: `${c.shortSha} · ${c.authorName}`,
            shortSha: c.shortSha,
            sha: c.sha,
          })),
        });
      }
    }

    // Quick actions
    if ((category === 'all' || category === 'actions') && quickActions.length > 0) {
      const matched = quickActions.filter((action) => {
        if (!queryLower) return true;
        if (action.title.toLowerCase().includes(queryLower)) return true;
        if (action.subtitle.toLowerCase().includes(queryLower)) return true;
        return (action.keywords || []).some((kw) => kw.toLowerCase().includes(queryLower));
      });
      if (matched.length > 0) {
        out.push({
          category: 'actions',
          items: matched.slice(0, category === 'actions' ? 20 : 4).map((action) => ({
            id: `action:${action.id}`,
            category: 'actions',
            title: action.title,
            subtitle: action.subtitle,
            badge: action.badge,
            icon: action.icon,
            onSelect: action.onSelect,
          })),
        });
      }
    }

    return out;
  }, [
    category,
    trimmedQuery,
    queryLower,
    changedFiles,
    recentFiles,
    fileResults,
    contentResults,
    canJumpToIssue,
    issues,
    memos,
    isGitRepo,
    effectiveCommits,
    quickActions,
  ]);

  const flatItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, category]);

  const resolvedIndex = flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : -1;
  const activeItem = resolvedIndex >= 0 ? flatItems[resolvedIndex] : null;

  useEffect(() => {
    if (!activeItem) return;
    const el = itemRefs.current.get(activeItem.id);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeItem]);

  const selectItem = useCallback(
    (item: PaletteItem) => {
      onOpenChange(false);
      if (item.category === 'files') {
        onSelectFile(item.path);
      } else if (item.category === 'content') {
        onSelectFile(item.path, item.line);
      } else if (item.category === 'issues') {
        onSelectIssue(item.issueNumber);
      } else if (item.category === 'memos') {
        onSelectMemo(item.memoId);
      } else if (item.category === 'commits') {
        onSelectCommit(item.sha);
      } else if (item.category === 'actions') {
        item.onSelect();
      }
    },
    [onOpenChange, onSelectFile, onSelectIssue, onSelectMemo, onSelectCommit],
  );

  const cycleCategory = (dir: 1 | -1) => {
    const idx = CATEGORY_OPTIONS.findIndex((o) => o.id === category);
    const nextIdx = (idx + dir + CATEGORY_OPTIONS.length) % CATEGORY_OPTIONS.length;
    setCategory(CATEGORY_OPTIONS[nextIdx].id);
  };

  const isSearching = fileLoading || contentLoading;

  let runningFlatIdx = 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(560px,calc(100vw-24px))] max-h-[min(540px,calc(100vh-48px))] overflow-hidden p-0 flex flex-col">
        <DialogTitle className="sr-only">통합 빠른 이동 및 전역 검색</DialogTitle>

        {/* Search Input Row */}
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--ui-border)] px-3.5 py-2.5 pr-10">
          {isSearching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--ui-primary)]" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-[var(--ui-muted)]" />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeItem ? `palette-opt-${activeItem.id}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (flatItems.length > 0) {
                  setActiveIndex((prev) => (prev + 1) % flatItems.length);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (flatItems.length > 0) {
                  setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
                }
              } else if (e.key === 'Tab') {
                e.preventDefault();
                cycleCategory(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Enter' && activeItem) {
                e.preventDefault();
                selectItem(activeItem);
              }
            }}
            placeholder="파일, 본문(2자 이상), #이슈, 메모, 커밋 검색…"
            className="w-full bg-transparent text-[13.5px] text-[var(--ui-fg)] placeholder:text-[var(--ui-muted)] focus:outline-none"
          />
        </div>

        {/* Category Filter Strip */}
        <div
          role="group"
          aria-label="검색 분류"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1.5"
        >
          {CATEGORY_OPTIONS.map((opt) => {
            const selected = category === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setCategory(opt.id);
                  inputRef.current?.focus();
                }}
                className={`shrink-0 rounded px-2 py-0.5 text-[11.5px] transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-primary)] shadow-xs'
                    : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
          <span className="ml-auto hidden shrink-0 text-[10.5px] text-[var(--ui-muted)] sm:inline">
            Tab 분류 전환
          </span>
        </div>

        {/* Results */}
        <div
          id={listboxId}
          role="listbox"
          aria-label="검색 결과"
          className="min-h-[180px] flex-1 overflow-y-auto overscroll-contain py-1.5"
        >
          {flatItems.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[var(--ui-muted)]">
              {isSearching
                ? '검색 중…'
                : category === 'content' && trimmedQuery.length < 2
                  ? '본문 검색은 2자 이상 입력해 주세요.'
                  : '일치하는 항목이 없습니다.'}
            </div>
          ) : (
            sections.map((section) => (
              <div key={section.category} className="mb-1.5 last:mb-0">
                <div className="flex items-center justify-between px-3.5 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--ui-muted)]">
                  <span>{SECTION_LABELS[section.category]}</span>
                  {section.category === 'files' && fileTruncated ? (
                    <span className="font-normal normal-case">일부 결과만 표시됨</span>
                  ) : section.category === 'content' && contentTruncated ? (
                    <span className="font-normal normal-case">일부 결과만 표시됨</span>
                  ) : null}
                </div>
                {section.items.map((item) => {
                  const idx = runningFlatIdx;
                  runningFlatIdx += 1;
                  const isActive = idx === resolvedIndex;
                  return (
                    <button
                      key={item.id}
                      id={`palette-opt-${item.id}`}
                      ref={(el) => {
                        if (el) itemRefs.current.set(item.id, el);
                        else itemRefs.current.delete(item.id);
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem(item)}
                      className={`flex w-full items-start gap-2.5 px-3.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--ui-accent-soft)] text-[var(--ui-fg)]'
                          : 'text-[var(--ui-soft)] hover:bg-[var(--ui-hover)]'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0 text-[var(--ui-muted)]">
                        {item.category === 'files' ? (
                          item.isDir ? (
                            <Folder className="h-3.5 w-3.5" />
                          ) : (
                            <FileCode2 className="h-3.5 w-3.5" />
                          )
                        ) : item.category === 'content' ? (
                          <FileText className="h-3.5 w-3.5 text-[var(--ui-primary)]" />
                        ) : item.category === 'issues' ? (
                          <CircleDot
                            className={`h-3.5 w-3.5 ${item.state === 'CLOSED' ? 'text-[var(--ui-muted)]' : 'text-[var(--ui-ok)]'}`}
                          />
                        ) : item.category === 'memos' ? (
                          <StickyNote className="h-3.5 w-3.5 text-[var(--ui-warn)]" />
                        ) : item.category === 'actions' ? (
                          (item.icon ?? <Zap className="h-3.5 w-3.5 text-[var(--ui-primary)]" />)
                        ) : (
                          <GitCommitHorizontal className="h-3.5 w-3.5 text-[var(--ui-primary)]" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-[var(--ui-fg)]">
                            {item.title}
                          </span>
                          {item.category === 'content' ? (
                            <span className="font-mono-code tabular shrink-0 rounded bg-[var(--ui-subtle)] px-1 py-[1px] text-[10px] text-[var(--ui-primary)]">
                              L{item.line}
                            </span>
                          ) : null}
                          {item.category === 'files' && item.badge ? (
                            <span className="font-mono-code shrink-0 rounded bg-[var(--ui-subtle)] px-1 py-[1px] text-[10px] text-[var(--ui-changed)]">
                              {item.badge}
                            </span>
                          ) : item.category === 'actions' && item.badge ? (
                            <span className="shrink-0 rounded bg-[var(--ui-accent-soft)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--ui-primary)]">
                              {item.badge}
                            </span>
                          ) : null}
                        </div>
                        {item.category === 'content' ? (
                          <div className="font-mono-code truncate text-[11px] text-[var(--ui-muted)]">
                            <span>{item.preview.slice(0, item.matchStart)}</span>
                            <mark className="devflow-find-match">
                              {item.preview.slice(item.matchStart, item.matchEnd)}
                            </mark>
                            <span>{item.preview.slice(item.matchEnd)}</span>
                          </div>
                        ) : (
                          <div className="truncate text-[11px] text-[var(--ui-muted)]">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-[10.5px] text-[var(--ui-muted)]">
          <span>↑↓ 이동 · Enter 열기 · Esc 닫기</span>
          <span className="font-mono-code tabular">
            {trimmedQuery.length === 1 ? '본문 검색은 2자 이상' : `${flatItems.length}개 항목`}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
