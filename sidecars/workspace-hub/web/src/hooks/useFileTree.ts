import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { FileTreeResponse } from '@/types';

/** Don't re-read the tree on every focus: once per few seconds is enough to catch outside edits. */
const FOCUS_THROTTLE_MS = 4_000;

type Notify = (msg: string, isError?: boolean) => void;

/**
 * The File tab's workspace tree. Like the other data hooks, it follows one rule:
 * when something may have changed, refresh now if the tab is on screen, otherwise remember
 * it is stale and refresh when the tab is opened (`invalidate` / `activate`).
 */
export function useFileTree(showToast: Notify) {
  const [fileTree, setFileTree] = useState<FileTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const includeIgnoredRef = useRef(includeIgnored);
  const reqIdRef = useRef(0);
  const staleRef = useRef(false);
  const lastSyncRef = useRef(0);

  const refresh = useCallback(
    async (targetRepo: string | null, options?: { silent?: boolean }) => {
      if (!targetRepo) return;
      const reqId = ++reqIdRef.current;
      const silent = Boolean(options?.silent);
      lastSyncRef.current = Date.now();
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams({
          repoPath: targetRepo,
          includeIgnored: includeIgnoredRef.current ? '1' : '0',
        });
        const data = await apiFetch<FileTreeResponse>(`/api/files/tree?${qs.toString()}`);
        if (reqId !== reqIdRef.current) return;
        staleRef.current = false;
        setStale(false);
        setFileTree(data);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent) {
          showToast(
            `파일 목록 조회 실패: ${err instanceof Error ? err.message : String(err)}`,
            true,
          );
        }
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [showToast],
  );

  /** Something on disk may have changed. */
  const invalidate = useCallback(
    (targetRepo: string | null, isActive: boolean) => {
      if (isActive && targetRepo) void refresh(targetRepo, { silent: true });
      else {
        staleRef.current = true;
        setStale(true);
      }
    },
    [refresh],
  );

  /** The tab was opened: catch up if anything changed while it was hidden. */
  const activate = useCallback(
    (targetRepo: string | null) => {
      if (!targetRepo || !staleRef.current) return;
      staleRef.current = false;
      setStale(false);
      void refresh(targetRepo, { silent: true });
    },
    [refresh],
  );

  const focusThrottleElapsed = useCallback(
    () => Date.now() - lastSyncRef.current >= FOCUS_THROTTLE_MS,
    [],
  );

  /** The panel got focus back while this tab is open: pick up edits made elsewhere. */
  const syncOnFocus = useCallback(
    (targetRepo: string | null) => {
      if (targetRepo && focusThrottleElapsed()) void refresh(targetRepo, { silent: true });
    },
    [focusThrottleElapsed, refresh],
  );

  const toggleIncludeIgnored = useCallback(
    (targetRepo: string | null) => {
      includeIgnoredRef.current = !includeIgnoredRef.current;
      setIncludeIgnored(includeIgnoredRef.current);
      void refresh(targetRepo);
    },
    [refresh],
  );

  /** Another workspace (or none) was opened. */
  const clear = useCallback(() => {
    reqIdRef.current += 1;
    staleRef.current = false;
    setStale(false);
    setLoading(false);
    setFileTree(null);
  }, []);

  return {
    fileTree,
    loading,
    stale,
    includeIgnored,
    refresh,
    invalidate,
    activate,
    syncOnFocus,
    focusThrottleElapsed,
    toggleIncludeIgnored,
    clear,
  };
}
