import {
  ArrowLeft,
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  GitCommitHorizontal,
  Globe,
  History,
  Loader2,
  Maximize2,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Save,
  Search,
  StickyNote,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeSelection } from '@/components/CodeViewer';
import { DocumentFindBar, findMatchRanges } from '@/components/DocumentFindBar';
import { FilePreviewPane } from '@/components/FilePreviewPane';
import { Button } from '@/components/ui/button';
import {
  type BlameOverlayData,
  formatRelativeBlameTime,
  lookupBlameCommit,
} from '@/lib/blame-overlay';
import type { ElementCaptureResult } from '@/lib/element-capture';
import { formatLineRange, formatPickedComponentSummary } from '@/lib/html-picker';
import {
  attachAndNotify,
  copyAndNotify,
  dispatchPromptOrAttach,
  openNativeTabAndNotify,
  type PromptDeliveryMode,
} from '@/lib/notify';
import {
  ApiError,
  apiFetch,
  copyTextToClipboard,
  fetchRawAsDataUrl,
  getHostMediaCapabilities,
  getUrlToken,
  uploadCapture,
} from '@/lib/sidecar';
import { useDismiss } from '@/lib/use-dismiss';
import { formatShortTime } from '@/lib/utils';
import type {
  FileContentResponse,
  FileSaveResponse,
  GitBlameResponse,
  MemoNote,
  PickedElementEntry,
  PickedHtmlComponent,
} from '@/types';
import {
  buildCodeSelectionAttachment,
  buildPickedElementAttachment,
  buildPickedElementsBundleAttachment,
} from '../../../../../../src/chat-context.mjs';
import { parseChangedLines } from '../../../../../../src/diff-lines.mjs';
import { tokenizeIssueReferences } from '../../../../../../src/issue-links.mjs';
import {
  filterConciseComputedStyles,
  formatPickedElementsBundlePrompt,
} from '../../../../../../src/picker-context.mjs';
import { FileStatusBadge } from './FileBadges';
import { HtmlPreviewPane } from './HtmlPreviewPane';
import { PickedElementsDrawer } from './PickedElementsDrawer';
import { type SvgBgMode, type SvgMeta, SvgPreviewPane } from './SvgPreviewPane';
import { UnifiedDiffView } from './UnifiedDiffView';
import { joinRootPath } from './utils';
import { VisualDiffView } from './VisualDiffView';

// CodeMirror and its language packs are the bulk of the bundle; load them when a file is first shown as code.
const CodeViewer = lazy(() =>
  import('@/components/CodeViewer').then((m) => ({ default: m.CodeViewer })),
);

export type ViewMode = 'preview' | 'code' | 'diff';
const SVG_ZOOM_STEPS = [50, 75, 100, 150, 200, 300, 400] as const;

/** Actions that would drop unsaved edits, so they ask first. */
type LeaveAction = 'back' | 'reload' | 'exit-edit';

interface FileDetailViewProps {
  repoPath: string;
  rootPath: string;
  filePath: string;
  /** Open straight into the diff (e.g. from "Diff 바로 보기"); otherwise picked from the file type. */
  initialViewMode?: ViewMode;
  /** 1-based line to highlight and scroll to when opening from global search. */
  initialLine?: number | null;
  /** Commit to diff against instead of HEAD (the branch's merge-base when opened from "PR 전체"). */
  diffBase?: string | null;
  /** Whether the File tab is visible; keyboard shortcuts only apply then. */
  isActive: boolean;
  mcpMode: boolean;
  defaultDeliveryMode?: PromptDeliveryMode;
  canJumpToIssue?: boolean;
  linkedMemos?: MemoNote[];
  allMemos?: MemoNote[];
  onOpenMemo?: (memoId: string) => void;
  onCreateLinkedMemo?: (filePath: string) => void;
  onLinkExistingMemo?: (memoId: string, filePath: string) => void;
  onUnlinkMemo?: (memoId: string, filePath: string) => void;
  onJumpToIssue?: (issueNumber: number, targetSubRepoPath?: string | null) => void;
  onJumpToCommit?: (sha: string, targetSubRepoPath?: string | null) => void;
  onBack: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

/** One open file: preview / code / diff, document find, and the HTML component picker. */
export function FileDetailView({
  repoPath,
  rootPath,
  filePath: selectedPath,
  initialViewMode,
  initialLine = null,
  diffBase,
  isActive,
  mcpMode,
  defaultDeliveryMode = 'chat',
  canJumpToIssue = false,
  linkedMemos = [],
  allMemos = [],
  onOpenMemo,
  onCreateLinkedMemo,
  onLinkExistingMemo,
  onUnlinkMemo,
  onJumpToIssue,
  onJumpToCommit,
  onBack,
  onNotify,
}: FileDetailViewProps) {
  const [fileContent, setFileContent] = useState<FileContentResponse | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('code');
  const [svgDiffMode, setSvgDiffMode] = useState<'visual' | 'text'>('visual');
  const [pickerEnabled, setPickerEnabled] = useState(false);
  const [pickedEntries, setPickedEntries] = useState<PickedElementEntry[]>([]);
  const [activePickedUid, setActivePickedUid] = useState<string | null>(null);
  const [pickerMultiMode, setPickerMultiMode] = useState(false);
  const [pickerIncludeCapture, setPickerIncludeCapture] = useState(true);
  const [pickerSharedNote, setPickerSharedNote] = useState('');
  const [pickerDeliveryMode, setPickerDeliveryMode] =
    useState<PromptDeliveryMode>(defaultDeliveryMode);
  useEffect(() => {
    setPickerDeliveryMode(defaultDeliveryMode);
  }, [defaultDeliveryMode]);
  const [pickerSending, setPickerSending] = useState(false);
  const pickerUidSeqRef = useRef(0);
  const pickerMultiModeRef = useRef(pickerMultiMode);
  pickerMultiModeRef.current = pickerMultiMode;
  const lastPickedUidByKeyRef = useRef<Map<string, string>>(new Map());
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [mcpRawDataUrl, setMcpRawDataUrl] = useState<string>('');
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [svgZoom, setSvgZoom] = useState<'fit' | number>('fit');
  const [svgBg, setSvgBg] = useState<SvgBgMode>('checker');
  const [svgMeta, setSvgMeta] = useState<SvgMeta | null>(null);
  const [svgAncestorPick, setSvgAncestorPick] = useState<{ index: number; seq: number } | null>(
    null,
  );
  const [htmlHasScripts, setHtmlHasScripts] = useState(false);
  const [htmlPreviewMode, setHtmlPreviewMode] = useState<'live' | 'static'>('live');
  const [iframeBootState, setIframeBootState] = useState<'idle' | 'loading' | 'ready' | 'blocked'>(
    'idle',
  );

  // Editing: `draft` holds the editor text once the user types (null = same as on disk).
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<LeaveAction | null>(null);
  const [memoMenuOpen, setMemoMenuOpen] = useState(false);
  const memoMenuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(memoMenuOpen, memoMenuRef, () => setMemoMenuOpen(false));

  // Document find state (detail view)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findFocusSignal, setFindFocusSignal] = useState(0);
  const [reportedFindTotal, setReportedFindTotal] = useState(0);
  const [filterFocusSignal, setFilterFocusSignal] = useState(0);

  // Per-line Git Blame state (lazy-fetched only when enabled)
  const [blameEnabled, setBlameEnabled] = useState(false);
  const [blameLoading, setBlameLoading] = useState(false);
  const [blameError, setBlameError] = useState<string | null>(null);
  const [blameResponse, setBlameResponse] = useState<GitBlameResponse | null>(null);
  const [activeCodeLine, setActiveCodeLine] = useState<number>(1);
  const blameCacheRef = useRef<Map<string, GitBlameResponse>>(new Map());
  const blameReqIdRef = useRef(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeFindMarkRef = useRef<HTMLElement | null>(null);
  const contentReqIdRef = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const savingRef = useRef(false);
  const effectiveRoot = rootPath || repoPath;
  const absFilePath = joinRootPath(effectiveRoot, selectedPath);

  const loadFileDetail = useCallback(
    async (relPath: string, opts?: { preserveViewMode?: boolean; initialViewMode?: ViewMode }) => {
      if (!repoPath) return;
      const reqId = ++contentReqIdRef.current;
      setContentLoading(true);
      setContentError(null);
      if (!opts?.preserveViewMode) {
        setHighlightRange(null);
        setPickedEntries([]);
        setActivePickedUid(null);
        setPickerSharedNote('');
        setPickerEnabled(false);
        setSvgZoom('fit');
        setSvgMeta(null);
        setSvgAncestorPick(null);
        setHtmlHasScripts(false);
        setIframeBootState('idle');
        setPreviewNonce((n) => n + 1);
      }

      try {
        const qs = new URLSearchParams({
          repoPath,
          path: relPath,
          includeDiff: '1',
        });
        if (diffBase) qs.set('diffBase', diffBase);
        const data = await apiFetch<FileContentResponse>(`/api/files/content?${qs.toString()}`);
        if (reqId !== contentReqIdRef.current) return;
        setFileContent(data);
        if (!opts?.preserveViewMode) {
          if (data.previewKind === 'svg' && !data.deleted) {
            setPickerEnabled(true);
          }
          if (initialLine && initialLine > 0 && !data.deleted && !data.isBinary && !data.tooLarge) {
            setViewMode('code');
            setHighlightRange({ start: initialLine, end: initialLine });
            setActiveCodeLine(initialLine);
          } else if (opts?.initialViewMode === 'diff' && (data.status || data.diff)) {
            setViewMode('diff');
          } else if (
            opts?.initialViewMode === 'code' &&
            !data.deleted &&
            !data.isBinary &&
            !data.tooLarge
          ) {
            setViewMode('code');
          } else {
            const kind = data.previewKind || 'none';
            if (kind !== 'none' && !data.deleted) {
              setViewMode('preview');
            } else if (data.deleted && data.diff) {
              setViewMode('diff');
            } else {
              setViewMode('code');
            }
          }
        }
      } catch (err) {
        if (reqId !== contentReqIdRef.current) return;
        setFileContent(null);
        setContentError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === contentReqIdRef.current) {
          setContentLoading(false);
        }
      }
    },
    [repoPath, diffBase, initialLine],
  );

  // Load the file when the view opens (a new file remounts this view).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per view; opening another file remounts the view
  useEffect(() => {
    void loadFileDetail(selectedPath, { initialViewMode });
  }, []);

  const previewKind = fileContent?.previewKind || 'none';
  const canPreviewHtml = Boolean(previewKind === 'html' && !fileContent?.deleted);
  const canPreviewSvg = Boolean(previewKind === 'svg' && !fileContent?.deleted);
  const canPreviewInteractive = canPreviewHtml || canPreviewSvg;
  const canPreviewPane = Boolean(
    previewKind !== 'none' &&
      previewKind !== 'html' &&
      previewKind !== 'svg' &&
      !fileContent?.deleted,
  );
  const canShowPreview = canPreviewInteractive || canPreviewPane;
  const canShowCode = Boolean(
    fileContent && !fileContent.isBinary && !fileContent.deleted && !fileContent.tooLarge,
  );
  const canCopyContent = Boolean(canShowCode && fileContent?.content != null);
  const copyContentLabel = viewMode === 'preview' ? '원문 복사' : '파일 내용 복사';
  const canShowDiff = Boolean(fileContent?.status || fileContent?.diff);
  const rawPreviewUrl = mcpMode
    ? (fileContent?.previewAbsoluteUrl ?? null)
    : (fileContent?.previewUrl ?? null);
  const previewUrl = rawPreviewUrl ? `${rawPreviewUrl}&v=${previewNonce}` : '';
  const canOfferLiveHtmlPreview = Boolean(
    canPreviewHtml &&
      !fileContent?.tooLarge &&
      fileContent?.content != null &&
      Boolean(rawPreviewUrl),
  );
  const usesIframeHtmlPreview = Boolean(
    canOfferLiveHtmlPreview &&
      viewMode === 'preview' &&
      htmlPreviewMode === 'live' &&
      (!mcpMode || iframeBootState !== 'blocked'),
  );
  const codeSearchable = Boolean(fileContent && viewMode === 'code' && canShowCode);
  const diffSearchable = Boolean(fileContent && viewMode === 'diff' && canShowDiff);
  const htmlSearchable = Boolean(fileContent && viewMode === 'preview' && canPreviewHtml);
  const paneUnifiedSearchable = Boolean(
    fileContent &&
      viewMode === 'preview' &&
      canPreviewPane &&
      (previewKind === 'markdown' || previewKind === 'env'),
  );
  const paneFilterSearchable = Boolean(
    fileContent &&
      viewMode === 'preview' &&
      canPreviewPane &&
      (previewKind === 'json' || previewKind === 'csv'),
  );
  const usesUnifiedFindBar =
    codeSearchable || diffSearchable || htmlSearchable || paneUnifiedSearchable;

  // Change bars for the code view: untracked files have no diff against HEAD, so every line is new.
  const lineChanges = useMemo(() => {
    if (!fileContent || fileContent.deleted) return null;
    if (fileContent.status?.status === '?') {
      const text = fileContent.content ?? '';
      // A trailing newline ends the last line; it doesn't start another one.
      const total = text ? text.replace(/(\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).length : 0;
      return {
        added: Array.from({ length: total }, (_, i) => i + 1),
        modified: [],
        deletedBefore: [],
      };
    }
    return fileContent.diff ? parseChangedLines(fileContent.diff) : null;
  }, [fileContent]);

  const diffLines = useMemo(
    () => (fileContent?.diff ? fileContent.diff.split(/\r?\n/) : []),
    [fileContent?.diff],
  );

  // Only the diff view is counted here; the code viewer and preview panes count
  // their own matches and report them through setReportedFindTotal.
  const lineSearchData = useMemo(() => {
    if (!findOpen || !findQuery || !diffSearchable) {
      return {
        lineEntries: [] as Array<{ ranges: Array<{ start: number; end: number }>; offset: number }>,
        total: 0,
      };
    }
    const targetLines = diffLines;
    let running = 0;
    const lineEntries = targetLines.map((line) => {
      const ranges = findMatchRanges(line, findQuery, findCaseSensitive);
      const offset = running;
      running += ranges.length;
      return { ranges, offset };
    });
    return { lineEntries, total: running };
  }, [findOpen, findQuery, findCaseSensitive, diffSearchable, diffLines]);

  const totalFindMatches = diffSearchable
    ? lineSearchData.total
    : codeSearchable || htmlSearchable || paneUnifiedSearchable
      ? reportedFindTotal
      : 0;

  const resolvedFindIndex =
    totalFindMatches > 0
      ? ((findActiveIndex % totalFindMatches) + totalFindMatches) % totalFindMatches
      : -1;

  const handleFindNext = useCallback(() => {
    if (totalFindMatches <= 0) return;
    setFindActiveIndex((prev) => (prev + 1) % totalFindMatches);
  }, [totalFindMatches]);

  const handleFindPrev = useCallback(() => {
    if (totalFindMatches <= 0) return;
    setFindActiveIndex((prev) => (prev - 1 + totalFindMatches) % totalFindMatches);
  }, [totalFindMatches]);

  const handleFindClose = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindActiveIndex(0);
    setReportedFindTotal(0);
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: 'devflow-find-clear' }, '*');
    } catch {
      // Ignore postMessage failure
    }
  }, []);

  // Load raw data URL via MCP RPC for binary image previews inside MCP App
  useEffect(() => {
    if (!mcpMode || !repoPath || !selectedPath || !fileContent) {
      setMcpRawDataUrl('');
      return;
    }
    let cancelled = false;
    const kind = fileContent.previewKind || 'none';
    if (kind === 'image') {
      setMcpRawDataUrl('');
      void fetchRawAsDataUrl(repoPath, selectedPath)
        .then((url) => {
          if (!cancelled) setMcpRawDataUrl(url);
        })
        .catch(() => {
          if (!cancelled) setMcpRawDataUrl('');
        });
    } else {
      setMcpRawDataUrl('');
    }
    return () => {
      cancelled = true;
    };
  }, [mcpMode, repoPath, selectedPath, fileContent]);

  // Reset picker & find cursor on file change
  useEffect(() => {
    setFindActiveIndex(0);
  }, [findQuery, findCaseSensitive, viewMode, selectedPath]);

  useEffect(() => {
    setReportedFindTotal(0);
    setFindOpen(false);
    setFindQuery('');
    setFindActiveIndex(0);
    setBlameEnabled(false);
    setBlameResponse(null);
    setBlameError(null);
    setBlameLoading(false);
    setActiveCodeLine(1);
    blameReqIdRef.current += 1;
  }, [selectedPath]);

  // CodeMirror works with "\n" lines; compare and save in that form, restoring CRLF on save.
  const savedText = useMemo(
    () => (fileContent?.content ?? '').replace(/\r\n?/g, '\n'),
    [fileContent?.content],
  );
  const usesCrlf = Boolean(fileContent?.content?.includes('\r\n'));
  const dirty = draft !== null && draft !== savedText;
  const canEdit = Boolean(canShowCode && fileContent?.editable);
  const isMarkdownFile = previewKind === 'markdown';
  const canToggleBlame = Boolean(canShowCode && fileContent?.blameAvailable);
  const effectivePreviewContent = useMemo(() => {
    if (!fileContent) return null;
    if (isMarkdownFile && draft !== null) {
      return { ...fileContent, content: draft };
    }
    return fileContent;
  }, [fileContent, isMarkdownFile, draft]);

  const fetchBlameWindow = useCallback(
    async (opts?: { startLine?: number; endLine?: number }) => {
      if (!repoPath || !fileContent?.blameAvailable) return;
      const rangeKey =
        opts?.startLine && opts?.endLine ? `${opts.startLine}-${opts.endLine}` : 'default';
      const cacheKey = `${repoPath}:${selectedPath}:${fileContent.contentHash || ''}:${rangeKey}`;
      const cached = blameCacheRef.current.get(cacheKey);
      if (cached) {
        setBlameResponse(cached);
        setBlameError(null);
        return;
      }
      const reqId = ++blameReqIdRef.current;
      setBlameLoading(true);
      setBlameError(null);
      try {
        const qs = new URLSearchParams({ repoPath, path: selectedPath });
        if (opts?.startLine && opts?.endLine) {
          qs.set('startLine', String(opts.startLine));
          qs.set('endLine', String(opts.endLine));
        }
        const data = await apiFetch<GitBlameResponse>(`/api/git/blame?${qs.toString()}`);
        if (reqId !== blameReqIdRef.current) return;
        if (!data.available) {
          setBlameResponse(null);
          setBlameError(
            data.reason === 'untracked'
              ? '아직 추적되지 않은 파일입니다.'
              : data.reason === 'no_commits'
                ? '아직 커밋 이력이 없습니다.'
                : data.reason === 'not_git_repo'
                  ? 'Git 저장소가 아닙니다.'
                  : '변경 이력을 불러올 수 없습니다.',
          );
          return;
        }
        blameCacheRef.current.set(cacheKey, data);
        setBlameResponse(data);
      } catch (err) {
        if (reqId !== blameReqIdRef.current) return;
        setBlameResponse(null);
        setBlameError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === blameReqIdRef.current) {
          setBlameLoading(false);
        }
      }
    },
    [repoPath, selectedPath, fileContent?.blameAvailable, fileContent?.contentHash],
  );

  // Lazy-fetch blame only when enabled in Code view.
  useEffect(() => {
    if (!blameEnabled || !canToggleBlame || viewMode !== 'code' || dirty) return;
    if (!blameResponse) {
      void fetchBlameWindow();
      return;
    }
    if (
      blameResponse.truncated &&
      (activeCodeLine < blameResponse.startLine || activeCodeLine > blameResponse.endLine)
    ) {
      const timer = window.setTimeout(() => {
        const half = 200;
        const startLine = Math.max(1, activeCodeLine - half);
        const endLine = Math.min(
          blameResponse.totalLines || activeCodeLine + half,
          activeCodeLine + half,
        );
        void fetchBlameWindow({ startLine, endLine });
      }, 200);
      return () => window.clearTimeout(timer);
    }
  }, [
    blameEnabled,
    canToggleBlame,
    viewMode,
    dirty,
    blameResponse,
    activeCodeLine,
    fetchBlameWindow,
  ]);

  const activeBlameData = useMemo<BlameOverlayData | null>(() => {
    if (!blameEnabled || dirty || !blameResponse?.available) return null;
    return {
      commits: blameResponse.commits,
      lineShas: blameResponse.lineShas,
      startLine: blameResponse.startLine,
    };
  }, [blameEnabled, dirty, blameResponse]);

  const activeBlameCommit = useMemo(
    () => lookupBlameCommit(activeBlameData, activeCodeLine),
    [activeBlameData, activeCodeLine],
  );

  /** Save the draft. Returns true when the file on disk now matches the draft. */
  const saveFile = useCallback(
    async (force = false): Promise<boolean> => {
      const text = draftRef.current;
      if (!fileContent || text === null || savingRef.current) return false;
      if (text === savedText && !force) return true;
      savingRef.current = true;
      setSaving(true);
      try {
        await apiFetch<FileSaveResponse>('/api/files/content', {
          method: 'PUT',
          body: JSON.stringify({
            repoPath,
            path: selectedPath,
            content: usesCrlf ? text.replace(/\n/g, '\r\n') : text,
            baseHash: fileContent.contentHash,
            force,
          }),
        });
        setConflict(false);
        onNotify(`저장했습니다: ${selectedPath}`);
        await loadFileDetail(selectedPath, { preserveViewMode: true });
        // Keep anything typed while the save was in flight.
        if (draftRef.current === text) setDraft(null);
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setConflict(true);
          onNotify('파일이 다른 곳에서 변경되어 저장하지 않았습니다.', true);
        } else {
          onNotify(`저장 실패: ${err instanceof Error ? err.message : String(err)}`, true);
        }
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [fileContent, savedText, usesCrlf, repoPath, selectedPath, onNotify, loadFileDetail],
  );

  const performLeave = useCallback(
    (action: LeaveAction) => {
      setPendingLeave(null);
      setConflict(false);
      setDraft(null);
      if (action === 'back') {
        onBack();
      } else if (action === 'reload') {
        setPreviewNonce((n) => n + 1);
        void loadFileDetail(selectedPath, { preserveViewMode: true });
      } else {
        setEditing(false);
      }
    },
    [onBack, loadFileDetail, selectedPath],
  );

  const requestLeave = useCallback(
    (action: LeaveAction) => {
      if (dirty) setPendingLeave(action);
      else performLeave(action);
    },
    [dirty, performLeave],
  );

  const startEditing = useCallback(() => {
    setPickerEnabled(false);
    setViewMode('code');
    setEditing(true);
  }, []);

  // Cmd/Ctrl+S while editing, even when focus is outside the editor (the editor handles its own).
  useEffect(() => {
    if (!isActive || !editing) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      if (
        (ev.metaKey || ev.ctrlKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 's'
      ) {
        ev.preventDefault();
        void saveFile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, editing, saveFile]);

  // Global Cmd+E / Ctrl+E quick toggle between Markdown preview and code edit mode
  useEffect(() => {
    if (!isActive || !isMarkdownFile || !canEdit) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      if (
        (ev.metaKey || ev.ctrlKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'e'
      ) {
        ev.preventDefault();
        if (viewMode === 'preview') {
          startEditing();
        } else {
          setViewMode('preview');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, isMarkdownFile, canEdit, viewMode, startEditing]);

  // Global Cmd+F / Ctrl+F shortcut when detail document is open in active File tab
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && ev.key.toLowerCase() === 'f') {
        if (paneFilterSearchable) {
          ev.preventDefault();
          setFilterFocusSignal((n) => n + 1);
        } else if (usesUnifiedFindBar) {
          ev.preventDefault();
          setFindOpen(true);
          setFindFocusSignal((n) => n + 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, selectedPath, paneFilterSearchable, usesUnifiedFindBar]);

  // Automatically fall back to static Shadow DOM preview if the MCP host blocks the iframe.
  useEffect(() => {
    if (
      !mcpMode ||
      !canOfferLiveHtmlPreview ||
      viewMode !== 'preview' ||
      htmlPreviewMode !== 'live'
    ) {
      setIframeBootState('idle');
      return;
    }
    setIframeBootState('loading');
    const timer = window.setTimeout(() => {
      setIframeBootState((prev) => (prev === 'ready' ? prev : 'blocked'));
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [
    mcpMode,
    canOfferLiveHtmlPreview,
    viewMode,
    htmlPreviewMode,
    selectedPath,
    previewNonce,
    rawPreviewUrl,
  ]);

  // Sync find query & active match to standalone HTML preview iframe
  useEffect(() => {
    if (!usesIframeHtmlPreview) return;
    try {
      if (findOpen && findQuery) {
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: 'devflow-find',
            query: findQuery,
            caseSensitive: findCaseSensitive,
            activeIndex: findActiveIndex,
          },
          '*',
        );
      } else {
        iframeRef.current?.contentWindow?.postMessage({ type: 'devflow-find-clear' }, '*');
      }
    } catch {
      // Ignore postMessage failure before iframe loads
    }
  }, [usesIframeHtmlPreview, findOpen, findQuery, findCaseSensitive, findActiveIndex]);

  // Scroll active find mark into view for Code / Diff views
  useEffect(() => {
    if (!findOpen || !findQuery || resolvedFindIndex < 0) return;
    if (!codeSearchable && !diffSearchable) return;
    requestAnimationFrame(() => {
      activeFindMarkRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }, [resolvedFindIndex, findOpen, findQuery, findCaseSensitive, codeSearchable, diffSearchable]);

  const handleComponentPicked = useCallback(
    async (rawPicked: PickedHtmlComponent) => {
      const normalized: PickedHtmlComponent = {
        ...rawPicked,
        computedStyles: filterConciseComputedStyles(
          rawPicked.computedStyles,
          rawPicked.kind ?? 'html',
        ),
      };
      pickerUidSeqRef.current += 1;
      const uid = `el-${pickerUidSeqRef.current}`;
      const capKey = `${normalized.filePath}:${normalized.startLine}:${normalized.endLine}:${normalized.selector}`;
      lastPickedUidByKeyRef.current.set(capKey, uid);

      const shouldAppend = Boolean(pickerMultiModeRef.current || normalized.append);
      const isIframeHtml = Boolean(usesIframeHtmlPreview && normalized.kind !== 'svg');
      const newEntry: PickedElementEntry = {
        uid,
        component: normalized,
        note: '',
        captureDataUrl: null,
        captureStatus: isIframeHtml ? 'unsupported' : 'pending',
      };

      setPickedEntries((prev) => {
        if (!shouldAppend) return [newEntry];
        const exists = prev.findIndex(
          (e) =>
            e.component.startLine === normalized.startLine &&
            e.component.selector === normalized.selector,
        );
        if (exists >= 0) {
          const updated = [...prev];
          updated[exists] = { ...newEntry, note: prev[exists].note };
          return updated;
        }
        return [...prev, newEntry].slice(-10);
      });
      setActivePickedUid(uid);

      const rangeLabel = formatLineRange(normalized.startLine, normalized.endLine);
      if (shouldAppend) {
        onNotify(`${rangeLabel} <${normalized.tagName}> 요소를 작업 목록에 담았습니다.`);
      } else {
        const summary = formatPickedComponentSummary(normalized, effectiveRoot);
        const copied = await copyTextToClipboard(summary);
        onNotify(
          copied
            ? `${rangeLabel} <${normalized.tagName}> 선택됨 (요약 복사됨)`
            : `${rangeLabel} <${normalized.tagName}> 선택됨`,
        );
      }
    },
    [effectiveRoot, usesIframeHtmlPreview, onNotify],
  );

  const handleCaptureReady = useCallback(
    (picked: PickedHtmlComponent, result: ElementCaptureResult) => {
      const capKey = `${picked.filePath}:${picked.startLine}:${picked.endLine}:${picked.selector}`;
      const targetUid = lastPickedUidByKeyRef.current.get(capKey);
      if (!targetUid) return;
      setPickedEntries((prev) =>
        prev.map((entry) => {
          if (entry.uid !== targetUid) return entry;
          if (result.ok && result.dataUrl) {
            return { ...entry, captureDataUrl: result.dataUrl, captureStatus: 'ready' };
          }
          return { ...entry, captureDataUrl: null, captureStatus: 'unsupported' };
        }),
      );
    },
    [],
  );

  const handleDispatchPicked = useCallback(async () => {
    if (pickedEntries.length === 0 || pickerSending) return;
    setPickerSending(true);
    try {
      const captureUris: Array<string | null> = pickedEntries.map(() => null);
      const resourceLinks: Array<{ uri: string; name: string; mimeType: string; title: string }> =
        [];
      const inlineImages: Array<{ data: string; mimeType: string }> = [];
      const hostMedia = getHostMediaCapabilities();

      if (mcpMode && pickerIncludeCapture) {
        for (let idx = 0; idx < pickedEntries.length; idx += 1) {
          const entry = pickedEntries[idx];
          if (entry.captureStatus !== 'ready' || !entry.captureDataUrl) continue;
          const dataUrl = entry.captureDataUrl;
          const comma = dataUrl.indexOf(',');
          const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
          if (
            (pickerDeliveryMode === 'attach' && hostMedia.contextImage) ||
            (pickerDeliveryMode === 'chat' && hostMedia.messageImage)
          ) {
            inlineImages.push({ data: b64, mimeType: 'image/png' });
          } else {
            try {
              const name = `${entry.component.tagName}-L${entry.component.startLine}.png`;
              const uploaded = await uploadCapture(dataUrl, name);
              captureUris[idx] = uploaded.uri;
              resourceLinks.push({
                uri: uploaded.uri,
                name: uploaded.name,
                mimeType: uploaded.mimeType,
                title: `${entry.component.tagName} L${entry.component.startLine} 캡처`,
              });
            } catch {
              // Fall back silently to text-only entry if capture upload fails.
            }
          }
        }
      }

      const prompt = formatPickedElementsBundlePrompt(pickedEntries, {
        rootPath: effectiveRoot,
        sharedNote: pickerSharedNote,
        captureUris,
      });

      const first = pickedEntries[0].component;
      const lineRange = formatLineRange(first.startLine, first.endLine);
      const attachment =
        pickedEntries.length === 1
          ? buildPickedElementAttachment({
              rootPath: effectiveRoot,
              filePath: first.filePath,
              lineRange,
              tagName: first.tagName,
              id: first.id,
              selector: first.selector,
              kind: first.kind,
              comment: prompt,
              note: pickedEntries[0].note || pickerSharedNote,
              resourceLinks: resourceLinks.length > 0 ? resourceLinks : undefined,
              images: inlineImages.length > 0 ? inlineImages : undefined,
            })
          : buildPickedElementsBundleAttachment({
              rootPath: effectiveRoot,
              filePath: first.filePath,
              kind: first.kind,
              count: pickedEntries.length,
              prompt,
              resourceLinks: resourceLinks.length > 0 ? resourceLinks : undefined,
              images: inlineImages.length > 0 ? inlineImages : undefined,
            });

      await dispatchPromptOrAttach({
        delivery: pickerDeliveryMode,
        prompt,
        attachment,
        label: attachment.label || `${first.filePath}:${lineRange} <${first.tagName}>`,
        onNotify,
        images: inlineImages.length > 0 ? inlineImages : undefined,
      });
    } finally {
      setPickerSending(false);
    }
  }, [
    pickedEntries,
    pickerSending,
    pickerIncludeCapture,
    mcpMode,
    pickerDeliveryMode,
    effectiveRoot,
    pickerSharedNote,
    onNotify,
  ]);

  const handleEscapePicker = useCallback(() => {
    setPickerEnabled(false);
    onNotify(canPreviewSvg ? 'SVG 요소 선택을 종료했습니다.' : '컴포넌트 피커를 종료했습니다.');
  }, [canPreviewSvg, onNotify]);

  // Sync picker state to standalone HTML preview iframe
  const postPickerToggle = useCallback(
    (enabled: boolean) => {
      if (!usesIframeHtmlPreview) return;
      try {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'devflow-picker-toggle', enabled },
          '*',
        );
      } catch {
        // Ignore postMessage failure before iframe loads
      }
    },
    [usesIframeHtmlPreview],
  );

  useEffect(() => {
    postPickerToggle(pickerEnabled);
  }, [pickerEnabled, postPickerToggle]);

  // Listen for Component Picker and Find messages from standalone HTML preview iframe
  useEffect(() => {
    if (!usesIframeHtmlPreview) return;
    const onMessage = async (ev: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || ev.source !== iframeWin) return;
      const data = ev.data as {
        type?: string;
        payload?: PickedHtmlComponent;
        total?: number;
      } | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'devflow-preview-boot') {
        setIframeBootState('ready');
        return;
      }
      if (data.type === 'devflow-preview-ready') {
        setIframeBootState('ready');
        postPickerToggle(pickerEnabled);
        if (findOpen && findQuery) {
          try {
            iframeWin?.postMessage(
              {
                type: 'devflow-find',
                query: findQuery,
                caseSensitive: findCaseSensitive,
                activeIndex: findActiveIndex,
              },
              '*',
            );
          } catch {
            // Ignore
          }
        }
        return;
      }
      if (data.type === 'devflow-find-open') {
        setFindOpen(true);
        setFindFocusSignal((n) => n + 1);
        return;
      }
      if (data.type === 'devflow-find-result') {
        setReportedFindTotal(typeof data.total === 'number' ? data.total : 0);
        return;
      }
      if (data.type === 'devflow-picker-escaped') {
        handleEscapePicker();
        return;
      }
      if (pickerEnabled && data.type === 'devflow-component-picked' && data.payload) {
        await handleComponentPicked(data.payload);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    usesIframeHtmlPreview,
    pickerEnabled,
    postPickerToggle,
    findOpen,
    findQuery,
    findCaseSensitive,
    findActiveIndex,
    handleComponentPicked,
    handleEscapePicker,
  ]);

  const handleAttachCodeSelection = useCallback(
    async (sel: CodeSelection) => {
      const lineRange = formatLineRange(sel.startLine, sel.endLine);
      await attachAndNotify(
        buildCodeSelectionAttachment({
          rootPath: effectiveRoot,
          filePath: selectedPath,
          lineRange,
        }),
        `${selectedPath}:${lineRange}`,
        onNotify,
      );
    },
    [effectiveRoot, selectedPath, onNotify],
  );

  const token = getUrlToken();

  const rawParams = new URLSearchParams({
    repoPath,
    path: selectedPath,
  });
  if (token) rawParams.set('token', token);
  const rawUrl = `/api/files/raw?${rawParams.toString()}`;
  const handleOpenInNativeTab = useCallback(() => {
    void openNativeTabAndNotify(absFilePath, selectedPath, onNotify);
  }, [absFilePath, selectedPath, onNotify]);

  const handleOpenInBrowser = useCallback(async () => {
    try {
      await apiFetch<{ ok: boolean; url: string }>('/api/files/open-external', {
        method: 'POST',
        body: JSON.stringify({ repoPath, path: selectedPath }),
      });
      onNotify(`외부 브라우저에서 열었습니다: ${selectedPath}`);
    } catch (err) {
      onNotify(
        `외부 브라우저 열기 실패: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
  }, [repoPath, selectedPath, onNotify]);

  const stepSvgZoom = (dir: -1 | 1) => {
    setSvgZoom((curr) => {
      const currentPct = curr === 'fit' ? 100 : curr;
      if (dir === -1) {
        const prev = [...SVG_ZOOM_STEPS].reverse().find((s) => s < currentPct);
        return prev ?? SVG_ZOOM_STEPS[0];
      }
      const next = SVG_ZOOM_STEPS.find((s) => s > currentPct);
      return next ?? SVG_ZOOM_STEPS[SVG_ZOOM_STEPS.length - 1];
    });
  };

  activeFindMarkRef.current = null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* File Header */}
      <div className="shrink-0 space-y-2 border-b border-[var(--ui-border)] px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => requestLeave('back')}
            className="px-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            목록으로
          </Button>

          <div className="flex items-center gap-1.5">
            <FileStatusBadge
              status={fileContent?.status?.status}
              staged={fileContent?.status?.staged}
              unstaged={fileContent?.status?.unstaged}
              additions={fileContent?.status?.additions}
              deletions={fileContent?.status?.deletions}
            />
            {usesUnifiedFindBar || paneFilterSearchable ? (
              <Button
                type="button"
                variant={findOpen ? 'secondary' : 'ghost'}
                size="icon"
                title="문서 내 검색 (⌘F)"
                aria-label="문서 내 검색"
                onClick={() => {
                  if (paneFilterSearchable) {
                    setFilterFocusSignal((n) => n + 1);
                  } else {
                    setFindOpen(true);
                    setFindFocusSignal((n) => n + 1);
                  }
                }}
              >
                <Search className="h-3.5 w-3.5" />
              </Button>
            ) : null}
            {viewMode === 'code' && canToggleBlame ? (
              <Button
                type="button"
                variant={blameEnabled ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={blameEnabled}
                disabled={editing && dirty}
                title={
                  editing && dirty
                    ? '저장하지 않은 변경이 있어 Blame을 잠시 비활성화했습니다'
                    : '줄별 변경 이력(Git Blame) 표시 전환'
                }
                onClick={() => setBlameEnabled((prev) => !prev)}
                className="h-7 gap-1 px-2 text-[11.5px]"
              >
                {blameLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <History className="h-3.5 w-3.5" />
                )}
                Blame
              </Button>
            ) : null}
            {canCopyContent ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title={copyContentLabel}
                aria-label={copyContentLabel}
                onClick={async () => {
                  const text = draft ?? fileContent?.content ?? '';
                  const ok = await copyAndNotify(
                    text,
                    viewMode === 'preview'
                      ? `원문을 복사했습니다: ${selectedPath}`
                      : `파일 내용을 복사했습니다: ${selectedPath}`,
                    onNotify,
                  );
                  if (ok) {
                    setCopiedContent(true);
                    window.setTimeout(() => setCopiedContent(false), 1500);
                  }
                }}
              >
                {copiedContent ? (
                  <Check className="h-3.5 w-3.5 text-[var(--ui-ok)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
            ) : null}
            {onCreateLinkedMemo && fileContent && !fileContent.deleted ? (
              <div ref={memoMenuRef} className="relative">
                <Button
                  type="button"
                  variant={linkedMemos.length > 0 || memoMenuOpen ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-expanded={memoMenuOpen}
                  title="이 파일과 연결된 메모 관리"
                  onClick={() => setMemoMenuOpen((prev) => !prev)}
                  className="h-7 gap-1 px-2 text-[11.5px]"
                >
                  <StickyNote className="h-3.5 w-3.5 text-[var(--ui-warn)]" />
                  메모
                  {linkedMemos.length > 0 ? (
                    <span className="font-mono-code tabular text-[10.5px] text-[var(--ui-primary)]">
                      {linkedMemos.length}
                    </span>
                  ) : null}
                </Button>
                {memoMenuOpen ? (
                  <div
                    role="dialog"
                    aria-label="파일 메모 연결"
                    className="absolute right-0 top-full z-40 mt-1 w-60 rounded-lg border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-2 text-xs shadow-lg space-y-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setMemoMenuOpen(false);
                        onCreateLinkedMemo(selectedPath);
                      }}
                      className="flex w-full items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--ui-primary)] hover:brightness-105 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" />이 파일로 새 메모 작성
                    </button>
                    {onLinkExistingMemo && allMemos.length > 0 ? (
                      <div className="max-h-40 space-y-0.5 overflow-y-auto border-t border-[var(--ui-border)] pt-1.5">
                        <div className="px-1 text-[10.5px] font-medium text-[var(--ui-muted)]">
                          기존 메모 연결
                        </div>
                        {allMemos.map((m) => {
                          const alreadyLinked = linkedMemos.some((lm) => lm.id === m.id);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              disabled={alreadyLinked}
                              onClick={() => {
                                setMemoMenuOpen(false);
                                onLinkExistingMemo(m.id, selectedPath);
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
            ) : null}
            {mcpMode && fileContent && !fileContent.deleted ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title="Antigravity 파일 탭에서 열기"
                aria-label="Antigravity 파일 탭에서 열기"
                onClick={handleOpenInNativeTab}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="파일 다시 불러오기"
              aria-label="파일 다시 불러오기"
              onClick={() => requestLeave('reload')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${contentLoading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <span
              className="font-mono-code min-w-0 truncate text-[12.5px] font-medium text-[var(--ui-fg)]"
              title={selectedPath}
            >
              {selectedPath}
            </span>
            <button
              type="button"
              title="경로 복사"
              aria-label="경로 복사"
              onClick={async () => {
                const ok = await copyAndNotify(
                  selectedPath,
                  `경로를 복사했습니다: ${selectedPath}`,
                  onNotify,
                );
                if (ok) {
                  setCopiedPath(true);
                  window.setTimeout(() => setCopiedPath(false), 1500);
                }
              }}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
            >
              {copiedPath ? (
                <Check className="h-3 w-3 text-[var(--ui-ok)]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>

          {canShowCode && fileContent ? (
            editing ? (
              <div className="flex shrink-0 items-center gap-1">
                {dirty ? (
                  <span className="rounded bg-[color-mix(in_srgb,var(--ui-changed)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ui-changed)]">
                    수정됨
                  </span>
                ) : null}
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={!dirty || saving}
                  onClick={() => void saveFile()}
                  title="저장 (⌘S)"
                >
                  {saving ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  저장
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => requestLeave('exit-edit')}
                  title="편집 끝내기"
                >
                  <X className="h-3 w-3" />
                  편집 끝내기
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canEdit}
                onClick={startEditing}
                title={canEdit ? '파일 편집' : 'UTF-8 텍스트 파일만 편집할 수 있습니다'}
              >
                <Pencil className="h-3 w-3" />
                편집
              </Button>
            )
          ) : null}

          {fileContent ? (
            <div
              role="group"
              aria-label="파일 보기 모드"
              className="inline-flex shrink-0 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5 text-xs"
            >
              {canShowPreview ? (
                <button
                  type="button"
                  aria-pressed={viewMode === 'preview'}
                  disabled={dirty && !isMarkdownFile}
                  title={
                    dirty && !isMarkdownFile
                      ? '저장하거나 편집을 끝낸 뒤 전환할 수 있습니다'
                      : isMarkdownFile
                        ? '미리보기 (⌘E)'
                        : undefined
                  }
                  onClick={() => {
                    if (!isMarkdownFile) {
                      setEditing(false);
                      setDraft(null);
                    }
                    setViewMode('preview');
                  }}
                  className={`rounded px-2 py-0.5 transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                    viewMode === 'preview'
                      ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  미리보기
                </button>
              ) : null}
              {canShowCode ? (
                <button
                  type="button"
                  aria-pressed={viewMode === 'code'}
                  onClick={() => {
                    setPickerEnabled(false);
                    setViewMode('code');
                  }}
                  className={`rounded px-2 py-0.5 transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                    viewMode === 'code'
                      ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  코드
                </button>
              ) : null}
              {canShowDiff ? (
                <button
                  type="button"
                  aria-pressed={viewMode === 'diff'}
                  disabled={dirty}
                  title={dirty ? '저장하거나 편집을 끝낸 뒤 전환할 수 있습니다' : undefined}
                  onClick={() => {
                    setPickerEnabled(false);
                    setEditing(false);
                    setDraft(null);
                    setViewMode('diff');
                  }}
                  className={`rounded px-2 py-0.5 transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                    viewMode === 'diff'
                      ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  Diff
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {linkedMemos.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-[11px]">
          <span className="mr-1 inline-flex items-center gap-1 text-[var(--ui-muted)]">
            <StickyNote className="h-3 w-3 text-[var(--ui-warn)]" />
            연결된 메모
          </span>
          {linkedMemos.map((m) => (
            <span
              key={m.id}
              className="inline-flex max-w-[200px] items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-card)] pl-1.5 pr-0.5 py-[1px]"
            >
              <button
                type="button"
                onClick={() => onOpenMemo?.(m.id)}
                className="inline-flex min-w-0 items-center gap-1 text-[var(--ui-fg)] hover:text-[var(--ui-primary)] cursor-pointer"
              >
                {m.pinned ? (
                  <Pin className="h-2.5 w-2.5 shrink-0 text-[var(--ui-primary)]" />
                ) : null}
                <span className="truncate">{m.title}</span>
              </button>
              {onUnlinkMemo ? (
                <button
                  type="button"
                  aria-label={`${m.title} 메모 연결 해제`}
                  onClick={() => onUnlinkMemo(m.id, selectedPath)}
                  className="rounded p-0.5 text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-bad)] cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {pendingLeave ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--ui-changed)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-changed)_10%,transparent)] px-3.5 py-2 text-xs"
        >
          <span className="font-medium text-[var(--ui-fg)]">저장하지 않은 변경이 있습니다.</span>
          <span className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={async () => {
                const action = pendingLeave;
                if (await saveFile()) performLeave(action);
              }}
            >
              저장하고 계속
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => performLeave(pendingLeave)}
            >
              버리고 계속
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setPendingLeave(null)}>
              취소
            </Button>
          </span>
        </div>
      ) : null}

      {conflict ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] px-3.5 py-2 text-xs"
        >
          <span className="font-medium text-[var(--ui-bad)]">
            편집하는 동안 파일이 다른 곳에서 변경되었습니다.
          </span>
          <span className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => performLeave('reload')}
            >
              다시 불러오기 (내 변경 버림)
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void saveFile(true)}>
              내 변경으로 덮어쓰기
            </Button>
          </span>
        </div>
      ) : null}

      {usesUnifiedFindBar ? (
        <DocumentFindBar
          open={findOpen}
          query={findQuery}
          caseSensitive={findCaseSensitive}
          activeIndex={resolvedFindIndex}
          totalMatches={totalFindMatches}
          focusSignal={findFocusSignal}
          onQueryChange={setFindQuery}
          onToggleCaseSensitive={() => setFindCaseSensitive((prev) => !prev)}
          onNext={handleFindNext}
          onPrev={handleFindPrev}
          onClose={handleFindClose}
        />
      ) : null}

      {/* File Body */}
      {contentLoading && !fileContent ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--ui-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>파일을 불러오는 중…</span>
        </div>
      ) : contentError ? (
        <div className="p-4">
          <div className="rounded-md border border-[color-mix(in_srgb,var(--ui-bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)] p-3 text-xs text-[var(--ui-bad)]">
            파일을 열 수 없습니다: {contentError}
          </div>
        </div>
      ) : !fileContent ? null : viewMode === 'preview' && canPreviewInteractive ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Interactive HTML / SVG Preview + Component Picker Bar */}
          {canPreviewSvg ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3 py-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant={pickerEnabled ? 'default' : 'outline'}
                  size="sm"
                  aria-pressed={pickerEnabled}
                  onClick={() => setPickerEnabled((prev) => !prev)}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  요소 선택
                </Button>
                <div
                  role="group"
                  aria-label="SVG 배율"
                  className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => stepSvgZoom(-1)}
                    title="축소"
                    aria-label="축소"
                    className="flex h-6 w-6 items-center justify-center rounded text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                  >
                    <ZoomOut className="h-3 w-3" />
                  </button>
                  <span className="font-mono-code tabular min-w-[40px] px-1 text-center text-[11px] text-[var(--ui-fg)]">
                    {svgZoom === 'fit' ? '맞춤' : `${svgZoom}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => stepSvgZoom(1)}
                    title="확대"
                    aria-label="확대"
                    className="flex h-6 w-6 items-center justify-center rounded text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                  >
                    <ZoomIn className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSvgZoom('fit')}
                    title="화면에 맞춤"
                    aria-label="화면에 맞춤"
                    className={`flex h-6 items-center gap-0.5 rounded px-1.5 text-[11px] cursor-pointer ${
                      svgZoom === 'fit'
                        ? 'bg-[var(--ui-accent-soft)] font-medium text-[var(--ui-primary)]'
                        : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                    }`}
                  >
                    <Maximize2 className="h-2.5 w-2.5" />
                  </button>
                </div>
                <div
                  role="group"
                  aria-label="SVG 배경"
                  className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5 text-[11px]"
                >
                  {(
                    [
                      { value: 'checker', label: '체커' },
                      { value: 'light', label: '밝게' },
                      { value: 'dark', label: '어둡게' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={svgBg === opt.value}
                      onClick={() => setSvgBg(opt.value)}
                      className={`h-6 rounded px-1.5 transition-colors cursor-pointer ${
                        svgBg === opt.value
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => requestLeave('reload')}
                  title="미리보기 새로고침"
                  aria-label="미리보기 새로고침"
                >
                  <RefreshCw className="h-3 w-3" />
                </Button>
              </div>
              {svgMeta?.width && svgMeta?.height ? (
                <span className="font-mono-code tabular text-[10.5px] text-[var(--ui-muted)]">
                  {Math.round(svgMeta.width)}×{Math.round(svgMeta.height)}
                  {svgMeta.viewBox ? ` · ${svgMeta.viewBox}` : ''}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant={pickerEnabled ? 'default' : 'outline'}
                  size="sm"
                  aria-pressed={pickerEnabled}
                  onClick={() => setPickerEnabled((prev) => !prev)}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  컴포넌트 피커
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleOpenInBrowser()}
                  title="외부 브라우저에서 열기"
                >
                  <Globe className="h-3.5 w-3.5" />
                  브라우저에서 열기
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => requestLeave('reload')}
                  title="미리보기 새로고침"
                >
                  <RefreshCw className="h-3 w-3" />
                  새로고침
                </Button>
                {canOfferLiveHtmlPreview ? (
                  <div
                    role="group"
                    aria-label="HTML 미리보기 모드"
                    className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      aria-pressed={htmlPreviewMode === 'live'}
                      onClick={() => {
                        setHtmlPreviewMode('live');
                        setIframeBootState('loading');
                        if (iframeBootState === 'blocked') {
                          setPreviewNonce((n) => n + 1);
                        }
                      }}
                      className={`h-6 rounded px-1.5 transition-colors cursor-pointer ${
                        htmlPreviewMode === 'live'
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      실시간
                    </button>
                    <button
                      type="button"
                      aria-pressed={htmlPreviewMode === 'static'}
                      onClick={() => {
                        setHtmlPreviewMode('static');
                        setIframeBootState('idle');
                      }}
                      className={`h-6 rounded px-1.5 transition-colors cursor-pointer ${
                        htmlPreviewMode === 'static'
                          ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                          : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      정적
                    </button>
                  </div>
                ) : null}
              </div>
              <span className="text-[11px] text-[var(--ui-muted)]">
                {pickerEnabled
                  ? '요소를 클릭해 복사 · ESC 종료'
                  : usesIframeHtmlPreview
                    ? 'HTML 실시간 미리보기'
                    : mcpMode && htmlPreviewMode === 'live' && iframeBootState === 'blocked'
                      ? '실시간 미리보기 제한됨 · 정적 미리보기 표시 중'
                      : htmlHasScripts
                        ? '정적 미리보기 · 스크립트는 실시간 모드 또는 외부 브라우저에서 실행'
                        : 'HTML 정적 미리보기'}
              </span>
            </div>
          )}

          {pickerEnabled && !canPreviewSvg ? (
            <div className="shrink-0 border-b border-[color-mix(in_srgb,var(--ui-primary)_25%,transparent)] bg-[var(--ui-accent-soft)] px-3.5 py-1 text-[11.5px] text-[var(--ui-primary)]">
              미리보기에서 요소를 클릭하면 파일·라인·요소 요약이 클립보드에 자동 복사됩니다.
            </div>
          ) : null}

          {canPreviewSvg ? (
            fileContent.tooLarge || fileContent.content == null ? (
              <div className="flex min-h-0 flex-1 items-center justify-center p-4">
                <div className="space-y-3 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                  <p>
                    {fileContent.tooLarge
                      ? `파일 크기가 1MB를 초과하여 인라인 SVG 미리보기를 표시하지 않습니다 (${Math.round(fileContent.size / 1024)} KB).`
                      : 'SVG 파일 내용을 불러올 수 없습니다.'}
                  </p>
                  {mcpMode ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleOpenInNativeTab}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Antigravity 파일 탭에서 열기
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <SvgPreviewPane
                svgSource={fileContent.content}
                filePath={selectedPath}
                pickerEnabled={pickerEnabled}
                zoom={svgZoom}
                bg={svgBg}
                ancestorPickRequest={svgAncestorPick}
                onMetaChange={setSvgMeta}
                onPick={(picked) => void handleComponentPicked(picked)}
                onCaptureReady={handleCaptureReady}
                onEscapePicker={handleEscapePicker}
                onOpenCode={canShowCode ? () => setViewMode('code') : undefined}
              />
            )
          ) : fileContent.tooLarge || fileContent.content == null ? (
            <div className="flex min-h-0 flex-1 items-center justify-center p-4">
              <div className="space-y-3 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
                <p>
                  {fileContent.tooLarge
                    ? `파일 크기가 1MB를 초과하여 인라인 HTML 미리보기를 표시하지 않습니다 (${Math.round(fileContent.size / 1024)} KB).`
                    : 'HTML 파일 내용을 불러올 수 없습니다.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => void handleOpenInBrowser()}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    브라우저에서 열기
                  </Button>
                  {mcpMode ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleOpenInNativeTab}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Antigravity 파일 탭에서 열기
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : usesIframeHtmlPreview ? (
            <div className="min-h-0 flex-1 bg-white">
              <iframe
                ref={iframeRef}
                key={`${selectedPath}:${previewNonce}:${mcpMode ? 'mcp' : 'http'}`}
                src={previewUrl}
                title={`HTML Preview: ${selectedPath}`}
                // No allow-same-origin: the page runs in an opaque origin. The picker and
                // find bar talk to it only through postMessage.
                sandbox="allow-scripts allow-forms"
                className="h-full w-full border-0 bg-white"
              />
            </div>
          ) : (
            <HtmlPreviewPane
              htmlSource={fileContent.content}
              repoPath={repoPath}
              filePath={selectedPath}
              pickerEnabled={pickerEnabled}
              findQuery={findOpen ? findQuery : ''}
              findCaseSensitive={findCaseSensitive}
              findActiveIndex={findActiveIndex}
              onFindMatchCountChange={setReportedFindTotal}
              onPick={(picked) => void handleComponentPicked(picked)}
              onCaptureReady={handleCaptureReady}
              onEscapePicker={handleEscapePicker}
              onHasScriptsChange={setHtmlHasScripts}
            />
          )}

          <PickedElementsDrawer
            entries={pickedEntries}
            activeUid={activePickedUid}
            multiMode={pickerMultiMode}
            includeCapture={pickerIncludeCapture}
            sharedNote={pickerSharedNote}
            deliveryMode={pickerDeliveryMode}
            sending={pickerSending}
            onToggleMultiMode={() => setPickerMultiMode((prev) => !prev)}
            onSelectEntry={setActivePickedUid}
            onRemoveEntry={(uid) => {
              setPickedEntries((prev) => {
                const next = prev.filter((e) => e.uid !== uid);
                if (activePickedUid === uid) {
                  setActivePickedUid(next[next.length - 1]?.uid ?? null);
                }
                return next;
              });
            }}
            onClearAll={() => {
              setPickedEntries([]);
              setActivePickedUid(null);
              setPickerSharedNote('');
            }}
            onToggleIncludeCapture={() => setPickerIncludeCapture((prev) => !prev)}
            onChangeEntryNote={(uid, note) =>
              setPickedEntries((prev) => prev.map((e) => (e.uid === uid ? { ...e, note } : e)))
            }
            onChangeSharedNote={setPickerSharedNote}
            onChangeDeliveryMode={setPickerDeliveryMode}
            onPickAncestor={
              canPreviewSvg
                ? (idx) => setSvgAncestorPick((prev) => ({ index: idx, seq: (prev?.seq ?? 0) + 1 }))
                : undefined
            }
            onCopy={async () => {
              const prompt = formatPickedElementsBundlePrompt(pickedEntries, {
                rootPath: effectiveRoot,
                sharedNote: pickerSharedNote,
              });
              const ok = await copyTextToClipboard(prompt);
              onNotify(ok ? '요약본을 클립보드에 복사했습니다.' : '복사에 실패했습니다.', !ok);
            }}
            onViewCode={(startLine, endLine) => {
              setPickerEnabled(false);
              setHighlightRange({ start: startLine, end: endLine });
              setViewMode('code');
            }}
            onDispatch={() => void handleDispatchPicked()}
          />
        </div>
      ) : viewMode === 'preview' && canPreviewPane ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {isMarkdownFile && editing && dirty ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--ui-changed)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-changed)_10%,transparent)] px-3.5 py-1.5 text-xs">
              <span className="font-medium text-[var(--ui-fg)]">
                저장되지 않은 초안 미리보기 중
              </span>
              <span className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void saveFile()}
                  className="h-6 px-2 text-[11px]"
                >
                  저장
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setViewMode('code')}
                  className="h-6 px-2 text-[11px]"
                >
                  계속 편집
                </Button>
              </span>
            </div>
          ) : null}
          <FilePreviewPane
            repoPath={repoPath}
            filePath={selectedPath}
            fileContent={effectivePreviewContent ?? fileContent}
            rawUrl={mcpMode ? mcpRawDataUrl : rawUrl}
            onNotify={onNotify}
            onOpenNativeTab={mcpMode ? handleOpenInNativeTab : undefined}
            onOpenDiff={canShowDiff ? () => setViewMode('diff') : undefined}
            findQuery={findOpen ? findQuery : ''}
            findCaseSensitive={findCaseSensitive}
            findActiveIndex={findActiveIndex}
            onFindMatchCountChange={setReportedFindTotal}
            focusFilterSignal={filterFocusSignal}
          />
        </div>
      ) : viewMode === 'diff' && canShowDiff ? (
        previewKind === 'image' ? (
          <VisualDiffView
            repoPath={repoPath}
            filePath={selectedPath}
            basePath={fileContent.basePath || selectedPath}
            baseRef={fileContent.baseRef || diffBase || 'HEAD'}
            kind="image"
            hasBaseRevision={Boolean(fileContent.hasBaseRevision)}
            deleted={Boolean(fileContent.deleted)}
            currentRawUrl={mcpMode ? mcpRawDataUrl : rawUrl}
            currentSvgSource={null}
            currentSize={fileContent.size}
          />
        ) : previewKind === 'svg' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-xs">
              <div
                role="group"
                aria-label="SVG Diff 보기 방식"
                className="inline-flex rounded-md border border-[var(--ui-border)] bg-[var(--ui-bg)] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  aria-pressed={svgDiffMode === 'visual'}
                  onClick={() => setSvgDiffMode('visual')}
                  className={`h-6 rounded px-2 transition-colors cursor-pointer ${
                    svgDiffMode === 'visual'
                      ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  시각 비교
                </button>
                <button
                  type="button"
                  aria-pressed={svgDiffMode === 'text'}
                  onClick={() => setSvgDiffMode('text')}
                  className={`h-6 rounded px-2 transition-colors cursor-pointer ${
                    svgDiffMode === 'text'
                      ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                      : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                  }`}
                >
                  텍스트 Diff
                </button>
              </div>
            </div>
            {svgDiffMode === 'visual' ? (
              <VisualDiffView
                repoPath={repoPath}
                filePath={selectedPath}
                basePath={fileContent.basePath || selectedPath}
                baseRef={fileContent.baseRef || diffBase || 'HEAD'}
                kind="svg"
                hasBaseRevision={Boolean(fileContent.hasBaseRevision)}
                deleted={Boolean(fileContent.deleted)}
                currentRawUrl=""
                currentSvgSource={draft ?? fileContent.content ?? null}
                currentSize={fileContent.size}
              />
            ) : (
              <UnifiedDiffView
                lines={diffLines}
                find={
                  findOpen && findQuery
                    ? {
                        query: findQuery,
                        caseSensitive: findCaseSensitive,
                        lineEntries: lineSearchData.lineEntries,
                        activeIndex: resolvedFindIndex,
                        setActiveRef: (el) => {
                          if (el) activeFindMarkRef.current = el;
                        },
                      }
                    : null
                }
              />
            )}
          </div>
        ) : (
          <UnifiedDiffView
            lines={diffLines}
            find={
              findOpen && findQuery
                ? {
                    query: findQuery,
                    caseSensitive: findCaseSensitive,
                    lineEntries: lineSearchData.lineEntries,
                    activeIndex: resolvedFindIndex,
                    setActiveRef: (el) => {
                      if (el) activeFindMarkRef.current = el;
                    },
                  }
                : null
            }
          />
        )
      ) : fileContent.tooLarge ? (
        <div className="p-4">
          <div className="space-y-3 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            <p>
              파일 크기가 1MB를 초과하여 코드 뷰어에서 표시하지 않습니다 (
              {Math.round(fileContent.size / 1024)} KB).
            </p>
            {mcpMode ? (
              <Button type="button" variant="outline" size="sm" onClick={handleOpenInNativeTab}>
                <ExternalLink className="h-3.5 w-3.5" />
                Antigravity 파일 탭에서 열기
              </Button>
            ) : null}
          </div>
        </div>
      ) : fileContent.isBinary || fileContent.deleted ? (
        <div className="p-4">
          <div className="space-y-3 rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            <p>
              {fileContent.deleted
                ? '작업 트리에서 삭제된 파일입니다. Diff 탭에서 변경 내역을 확인할 수 있습니다.'
                : '바이너리 파일이므로 텍스트 미리보기를 지원하지 않습니다.'}
            </p>
            {mcpMode && !fileContent.deleted ? (
              <Button type="button" variant="outline" size="sm" onClick={handleOpenInNativeTab}>
                <ExternalLink className="h-3.5 w-3.5" />
                Antigravity 파일 탭에서 열기
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--ui-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>코드 뷰어를 불러오는 중…</span>
            </div>
          }
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {blameEnabled && canToggleBlame ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-[11.5px]">
                {blameLoading && !activeBlameCommit ? (
                  <span className="inline-flex items-center gap-1.5 text-[var(--ui-muted)]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    변경 이력을 불러오는 중…
                  </span>
                ) : blameError ? (
                  <span className="text-[var(--ui-bad)]">{blameError}</span>
                ) : editing && dirty ? (
                  <span className="text-[var(--ui-muted)]">
                    저장하지 않은 변경이 있어 Blame 표시가 일시 중지되었습니다.
                  </span>
                ) : activeBlameCommit ? (
                  <>
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono-code tabular shrink-0 text-[10.5px] text-[var(--ui-muted)]">
                        L{activeCodeLine}
                      </span>
                      {activeBlameCommit.uncommitted ? (
                        <span className="font-medium text-[var(--ui-changed)]">
                          {activeBlameCommit.authorName}
                        </span>
                      ) : (
                        <button
                          type="button"
                          title={`커밋 SHA 복사: ${activeBlameCommit.sha}`}
                          onClick={() =>
                            void copyAndNotify(
                              activeBlameCommit.sha,
                              `커밋 SHA를 복사했습니다: ${activeBlameCommit.shortSha}`,
                              onNotify,
                            )
                          }
                          className="font-mono-code inline-flex shrink-0 items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-card)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-fg)] hover:border-[var(--ui-primary)] hover:text-[var(--ui-primary)] cursor-pointer"
                        >
                          <GitCommitHorizontal className="h-2.5 w-2.5" />
                          {activeBlameCommit.shortSha}
                        </button>
                      )}
                      <span className="shrink-0 text-[var(--ui-soft)]">
                        {activeBlameCommit.authorName}
                      </span>
                      {activeBlameCommit.authoredAt ? (
                        <span
                          className="tabular shrink-0 text-[11px] text-[var(--ui-muted)]"
                          title={formatShortTime(activeBlameCommit.authoredAt)}
                        >
                          {formatRelativeBlameTime(activeBlameCommit.authoredAt)} 전
                        </span>
                      ) : null}
                      {activeBlameCommit.summary ? (
                        <span className="min-w-0 truncate text-[var(--ui-fg)]">
                          {canJumpToIssue && onJumpToIssue
                            ? tokenizeIssueReferences(activeBlameCommit.summary).map((tok, i) =>
                                tok.type === 'issue' ? (
                                  <button
                                    key={`${tok.issueNumber}-${i}`}
                                    type="button"
                                    onClick={() =>
                                      onJumpToIssue(
                                        tok.issueNumber,
                                        blameResponse?.repoPath ?? fileContent.blameRepoPath,
                                      )
                                    }
                                    className="font-mono-code text-[var(--ui-primary)] hover:underline cursor-pointer"
                                  >
                                    {tok.raw}
                                  </button>
                                ) : (
                                  <span key={`bt-${i}`}>{tok.value}</span>
                                ),
                              )
                            : activeBlameCommit.summary}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {canJumpToIssue && onJumpToIssue && activeBlameCommit.issueNumbers.length > 0
                        ? activeBlameCommit.issueNumbers.slice(0, 3).map((num) => (
                            <button
                              key={num}
                              type="button"
                              onClick={() =>
                                onJumpToIssue(
                                  num,
                                  blameResponse?.repoPath ?? fileContent.blameRepoPath,
                                )
                              }
                              className="font-mono-code rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-primary)] hover:underline cursor-pointer"
                              title={`이슈 #${num} 상세 열기`}
                            >
                              #{num}
                            </button>
                          ))
                        : null}
                      {!activeBlameCommit.uncommitted && onJumpToCommit ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            onJumpToCommit(
                              activeBlameCommit.sha,
                              blameResponse?.repoPath ?? fileContent.blameRepoPath,
                            )
                          }
                          className="h-6 px-2 text-[11px]"
                        >
                          그래프 보기
                        </Button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <span className="text-[var(--ui-muted)]">
                    L{activeCodeLine} · 줄을 클릭해 변경 이력을 확인하세요.
                    {blameResponse?.truncated
                      ? ` (대용량 파일: L${blameResponse.startLine}-L${blameResponse.endLine} 구간 표시 중)`
                      : ''}
                  </span>
                )}
              </div>
            ) : null}
            <CodeViewer
              key={selectedPath}
              content={draft ?? fileContent.content ?? ''}
              editable={editing}
              onChange={setDraft}
              onSave={() => void saveFile()}
              onLineNumberClick={({ startLine, endLine }) => {
                setActiveCodeLine(startLine);
                const link = `${selectedPath}:${formatLineRange(startLine, endLine)}`;
                void copyAndNotify(link, `줄 링크를 복사했습니다: ${link}`, onNotify);
              }}
              onActiveLineChange={setActiveCodeLine}
              onBlameLineClick={setActiveCodeLine}
              blameData={activeBlameData}
              filePath={selectedPath}
              active={isActive}
              highlightRange={highlightRange}
              findQuery={findOpen && codeSearchable ? findQuery : ''}
              findCaseSensitive={findCaseSensitive}
              findActiveIndex={resolvedFindIndex}
              onFindMatchCountChange={setReportedFindTotal}
              lineChanges={dirty ? null : lineChanges}
              onAttachSelection={(sel) => void handleAttachCodeSelection(sel)}
            />
          </div>
        </Suspense>
      )}
    </div>
  );
}
