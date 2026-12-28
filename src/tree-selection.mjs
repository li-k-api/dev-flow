/**
 * Pure helpers for multi-selection in the file tree. The React hook keeps the state;
 * these decide what is visible, what a Shift+click covers, and what to attach.
 */

/**
 * Tree nodes in the order they appear on screen: a folder's children follow it only
 * while the folder is open. Children loaded on demand take precedence over the ones
 * that came with the initial tree, the same rule the tree view renders with.
 *
 * @template {{ path: string, type: 'dir' | 'file', children?: any[] }} T
 * @param {T[] | null | undefined} roots
 * @param {{ has(path: string): boolean }} expandedDirs
 * @param {Record<string, T[] | undefined>} loadedChildren
 * @returns {T[]}
 */
export function flattenVisibleNodes(roots, expandedDirs, loadedChildren) {
  /** @type {T[]} */
  const out = [];
  const walk = (/** @type {T[] | null | undefined} */ nodes) => {
    if (!nodes) return;
    for (const node of nodes) {
      out.push(node);
      if (node.type !== 'dir' || !expandedDirs.has(node.path)) continue;
      walk(Object.hasOwn(loadedChildren, node.path) ? loadedChildren[node.path] : node.children);
    }
  };
  walk(roots);
  return out;
}

/**
 * Paths from `anchor` to `target` inclusive, in `order`. Without a usable anchor
 * (none yet, or no longer visible) the range is just the target.
 *
 * @param {string[]} order
 * @param {string | null | undefined} anchor
 * @param {string} target
 * @returns {string[]}
 */
export function rangeBetween(order, anchor, target) {
  const to = order.indexOf(target);
  if (to === -1) return [];
  const from = anchor ? order.indexOf(anchor) : -1;
  if (from === -1) return [target];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/**
 * Drop entries that sit inside a selected folder, since the folder already covers them.
 * Order is kept.
 *
 * @template {{ path: string, type: 'dir' | 'file' }} T
 * @param {T[]} items
 * @returns {T[]}
 */
export function dropCoveredItems(items) {
  const dirs = items.filter((item) => item.type === 'dir').map((item) => `${item.path}/`);
  if (dirs.length === 0) return items;
  return items.filter((item) => !dirs.some((dir) => item.path.startsWith(dir)));
}
