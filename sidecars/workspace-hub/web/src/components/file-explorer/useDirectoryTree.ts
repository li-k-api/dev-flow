import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { FileTreeDirResponse, FileTreeNode, FileTreeResponse } from '@/types';
import { collectDirsWithChanges, collectPreloadedDirPaths } from './utils';

const LOADING_INDICATOR_DELAY_MS = 150;

interface UseDirectoryTreeOptions {
  repoPath: string | null;
  includeIgnored: boolean;
  treeData: FileTreeResponse | null;
  onNotify: (msg: string, isError?: boolean) => void;
}

/**
 * Which folders are open, and the lazily loaded children of folders the initial
 * tree response didn't include. Keeps open folders on screen while a background
 * tree refresh revalidates them.
 */
export function useDirectoryTree({
  repoPath,
  includeIgnored,
  treeData,
  onNotify,
}: UseDirectoryTreeOptions) {
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [loadedChildren, setLoadedChildren] = useState<Record<string, FileTreeNode[]>>({});
  const [loadedDirTruncated, setLoadedDirTruncated] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());

  const dirReqGenRef = useRef(0);
  const inFlightDirsRef = useRef<Map<string, Promise<FileTreeNode[] | null>>>(new Map());
  const loadedChildrenRef = useRef<Record<string, FileTreeNode[]>>({});
  const expandedDirsRef = useRef<Set<string>>(new Set());
  const autoExpandedRepoRef = useRef<string | null>(null);
  const prevTreeDataRef = useRef<FileTreeResponse | null>(null);

  loadedChildrenRef.current = loadedChildren;
  expandedDirsRef.current = expandedDirs;

  // New workspace: start collapsed and let the next tree response auto-expand changed folders.
  useEffect(() => {
    setExpandedDirs(new Set());
    autoExpandedRepoRef.current = null;
    prevTreeDataRef.current = null;
  }, [repoPath]);

  // Clear lazy-loaded directory cache when workspace or ignore mode changes
  useEffect(() => {
    dirReqGenRef.current += 1;
    inFlightDirsRef.current.clear();
    loadedChildrenRef.current = {};
    setLoadedChildren({});
    setLoadedDirTruncated({});
    setLoadingDirs(new Set());
  }, [repoPath, includeIgnored]);

  const loadDirectory = useCallback(
    async (
      dirPath: string,
      opts?: { force?: boolean; silentOnMissing?: boolean; background?: boolean },
    ): Promise<FileTreeNode[] | null> => {
      if (!repoPath || !dirPath) return null;
      const gen = dirReqGenRef.current;
      if (!opts?.force && Object.hasOwn(loadedChildrenRef.current, dirPath)) {
        return loadedChildrenRef.current[dirPath];
      }
      const flightKey = `${gen}::${dirPath}`;
      if (!opts?.force) {
        const existing = inFlightDirsRef.current.get(flightKey);
        if (existing) return existing;
      }

      // Background revalidation keeps the current rows on screen without a spinner.
      // Foreground loads only show a spinner if they take long enough to notice,
      // so fast responses don't flash a "불러오는 중…" row before the children.
      const loadingTimer = opts?.background
        ? null
        : window.setTimeout(() => {
            if (dirReqGenRef.current !== gen) return;
            setLoadingDirs((prev) => {
              if (prev.has(dirPath)) return prev;
              const next = new Set(prev);
              next.add(dirPath);
              return next;
            });
          }, LOADING_INDICATOR_DELAY_MS);

      let promise: Promise<FileTreeNode[] | null> | null = null;
      promise = (async () => {
        try {
          const qs = new URLSearchParams({
            repoPath,
            dir: dirPath,
            includeIgnored: includeIgnored ? '1' : '0',
          });
          const data = await apiFetch<FileTreeDirResponse>(`/api/files/tree?${qs.toString()}`);
          if (dirReqGenRef.current !== gen) return null;
          setLoadedChildren((prev) => ({ ...prev, [dirPath]: data.entries }));
          setLoadedDirTruncated((prev) => {
            if (data.truncated) return { ...prev, [dirPath]: true };
            if (!(dirPath in prev)) return prev;
            const next = { ...prev };
            delete next[dirPath];
            return next;
          });
          return data.entries;
        } catch (err) {
          if (dirReqGenRef.current === gen) {
            const msg = err instanceof Error ? err.message : String(err);
            if (opts?.silentOnMissing && msg.includes('not found')) {
              setLoadedChildren((prev) => {
                if (!(dirPath in prev)) return prev;
                const next = { ...prev };
                delete next[dirPath];
                return next;
              });
              setExpandedDirs((prev) => {
                if (!prev.has(dirPath)) return prev;
                const next = new Set(prev);
                next.delete(dirPath);
                return next;
              });
            } else {
              onNotify(`폴더 목록 조회 실패: ${msg}`, true);
            }
          }
          return null;
        } finally {
          if (loadingTimer !== null) window.clearTimeout(loadingTimer);
          if (inFlightDirsRef.current.get(flightKey) === promise) {
            inFlightDirsRef.current.delete(flightKey);
          }
          if (dirReqGenRef.current === gen) {
            setLoadingDirs((prev) => {
              if (!prev.has(dirPath)) return prev;
              const next = new Set(prev);
              next.delete(dirPath);
              return next;
            });
          }
        }
      })();

      inFlightDirsRef.current.set(flightKey, promise);
      return promise;
    },
    [repoPath, includeIgnored, onNotify],
  );

  // Auto-expand changed folders on initial workspace load, or refresh open folders on tree reload
  useEffect(() => {
    if (!repoPath || !treeData) return;
    if (prevTreeDataRef.current === treeData) return;
    prevTreeDataRef.current = treeData;

    if (autoExpandedRepoRef.current !== repoPath) {
      autoExpandedRepoRef.current = repoPath;
      const dirsWithChanges = collectDirsWithChanges(treeData.tree);
      setExpandedDirs(dirsWithChanges.length > 0 ? new Set(dirsWithChanges) : new Set());
      return;
    }

    dirReqGenRef.current += 1;
    inFlightDirsRef.current.clear();
    setLoadingDirs(new Set());

    // Keep showing the cached children of open lazy-loaded folders while they
    // revalidate, so a background refresh doesn't collapse and re-expand them.
    // Everything else is dropped: preloaded folders now come from the fresh tree,
    // and closed folders reload when opened.
    const preloadedDirs = collectPreloadedDirPaths(treeData.tree);
    const dirsToReload = Array.from(expandedDirsRef.current).filter((d) => !preloadedDirs.has(d));
    const keep = new Set(dirsToReload);
    const pickKept = <T>(prev: Record<string, T>): Record<string, T> => {
      const next: Record<string, T> = {};
      for (const d of keep) {
        if (Object.hasOwn(prev, d)) next[d] = prev[d];
      }
      return next;
    };
    loadedChildrenRef.current = pickKept(loadedChildrenRef.current);
    setLoadedChildren(pickKept);
    setLoadedDirTruncated(pickKept);

    if (dirsToReload.length > 0) {
      void Promise.all(
        dirsToReload.map((d) =>
          loadDirectory(d, {
            force: true,
            silentOnMissing: true,
            background: Object.hasOwn(loadedChildrenRef.current, d),
          }),
        ),
      );
    }
  }, [repoPath, treeData, loadDirectory]);

  /** Open or close a folder, loading its children the first time it opens. */
  const toggleDir = useCallback(
    (node: FileTreeNode) => {
      const willOpen = !expandedDirsRef.current.has(node.path);
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(node.path)) next.delete(node.path);
        else next.add(node.path);
        return next;
      });
      const loaded = node.childrenLoaded || Object.hasOwn(loadedChildrenRef.current, node.path);
      if (willOpen && !loaded) {
        void loadDirectory(node.path);
      }
    },
    [loadDirectory],
  );

  /** Load any of these folders that aren't loaded yet, then open them all. */
  const expandToPaths = useCallback(
    async (dirPaths: string[]) => {
      if (dirPaths.length === 0) return;
      const preloaded = treeData ? collectPreloadedDirPaths(treeData.tree) : new Set<string>();
      const dirsToLoad = dirPaths.filter(
        (d) => !preloaded.has(d) && !Object.hasOwn(loadedChildrenRef.current, d),
      );
      if (dirsToLoad.length > 0) {
        await Promise.all(dirsToLoad.map((d) => loadDirectory(d)));
      }
      setExpandedDirs((prev) => new Set([...prev, ...dirPaths]));
    },
    [treeData, loadDirectory],
  );

  const collapseAll = useCallback(() => setExpandedDirs(new Set()), []);

  return {
    expandedDirs,
    loadedChildren,
    loadedDirTruncated,
    loadingDirs,
    toggleDir,
    expandToPaths,
    collapseAll,
  };
}

export type DirectoryTree = ReturnType<typeof useDirectoryTree>;
