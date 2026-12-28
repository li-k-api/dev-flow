import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { FileTreeNode } from '@/types';
import { flattenVisibleNodes, rangeBetween } from '../../../../../../src/tree-selection.mjs';
import type { ContextMenuTarget } from './FileContextMenu';
import type { DirectoryTree } from './useDirectoryTree';
import { treeNodeToTarget } from './utils';

const EMPTY: ReadonlySet<string> = new Set();

interface UseTreeSelectionOptions {
  roots: FileTreeNode[] | undefined;
  tree: DirectoryTree;
  /** False while the tree is off screen (search results, collapsed section): selection clears. */
  enabled: boolean;
  /** Escape clears the selection only while nothing else (menu, dialog, detail view) owns it. */
  escapeEnabled: boolean;
  /** Selection starts over when this changes (the workspace). */
  resetKey: string | null;
}

/**
 * Multi-selection in the "전체 파일" tree, file-manager style: Cmd/Ctrl+click toggles a
 * row, Shift+click selects a range from the last clicked row. A plain click keeps its
 * usual meaning (open the file, toggle the folder) and clears the selection.
 * Rows that stop being visible (folder closed, file gone) drop out of the selection.
 */
export function useTreeSelection({
  roots,
  tree,
  enabled,
  escapeEnabled,
  resetKey,
}: UseTreeSelectionOptions) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY);
  const anchorRef = useRef<string | null>(null);
  const { expandedDirs, loadedChildren } = tree;

  const visibleNodes = useCallback(
    () => flattenVisibleNodes(roots, expandedDirs, loadedChildren),
    [roots, expandedDirs, loadedChildren],
  );

  const clear = useCallback(() => {
    setSelected((prev) => (prev.size === 0 ? prev : EMPTY));
  }, []);

  // resetKey is only the trigger.
  useEffect(() => {
    anchorRef.current = null;
    setSelected(EMPTY);
  }, [resetKey]);

  useEffect(() => {
    if (!enabled) clear();
  }, [enabled, clear]);

  // Keep only rows still on screen; nothing to compute while the selection is empty.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(visibleNodes().map((n) => n.path));
      const next = new Set([...prev].filter((p) => visible.has(p)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleNodes]);

  const hasSelection = selected.size > 0;
  useEffect(() => {
    if (!escapeEnabled || !hasSelection) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.defaultPrevented) clear();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [escapeEnabled, hasSelection, clear]);

  /**
   * Handle a row click. Returns true when the click changed the selection, in which
   * case the row must not run its plain-click action.
   */
  const handleClick = useCallback(
    (ev: ReactMouseEvent, path: string): boolean => {
      const additive = ev.metaKey || ev.ctrlKey;
      if (!enabled) return false;
      if (ev.shiftKey) {
        const range = rangeBetween(
          visibleNodes().map((n) => n.path),
          anchorRef.current,
          path,
        );
        if (range.length === 1) anchorRef.current = path;
        setSelected((prev) => new Set(additive ? [...prev, ...range] : range));
        return true;
      }
      anchorRef.current = path;
      if (additive) {
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(path)) next.delete(path);
          else next.add(path);
          return next;
        });
        return true;
      }
      clear();
      return false;
    },
    [enabled, visibleNodes, clear],
  );

  /** Selected rows as menu targets, in screen order. */
  const selectedTargets = useCallback(
    (): ContextMenuTarget[] =>
      visibleNodes()
        .filter((n) => selected.has(n.path))
        .map(treeNodeToTarget),
    [visibleNodes, selected],
  );

  return { selected, handleClick, clear, selectedTargets };
}

export type TreeSelection = ReturnType<typeof useTreeSelection>;
