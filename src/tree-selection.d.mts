interface TreeNodeLike {
  path: string;
  type: 'dir' | 'file';
  children?: TreeNodeLike[];
}

export function flattenVisibleNodes<T extends TreeNodeLike>(
  roots: T[] | null | undefined,
  expandedDirs: { has(path: string): boolean },
  loadedChildren: Record<string, T[] | undefined>,
): T[];

export function rangeBetween(
  order: string[],
  anchor: string | null | undefined,
  target: string,
): string[];

export function dropCoveredItems<T extends { path: string; type: 'dir' | 'file' }>(items: T[]): T[];
