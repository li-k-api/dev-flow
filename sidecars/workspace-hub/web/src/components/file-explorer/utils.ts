import type { FileGitStatus, FileTreeNode } from '@/types';
import { joinWorkspacePath } from '../../../../../../src/chat-context.mjs';
import type { ContextMenuTarget } from './FileContextMenu';

const BROWSER_OPEN_EXTS = new Set([
  '.html',
  '.htm',
  '.pdf',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.avif',
  '.mp4',
  '.webm',
  '.ogg',
  '.mp3',
  '.wav',
]);

export function isBrowserOpenableFile(name: string, ext?: string): boolean {
  const lowerExt = (ext || '').toLowerCase();
  if (lowerExt && BROWSER_OPEN_EXTS.has(lowerExt)) return true;
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return false;
  return BROWSER_OPEN_EXTS.has(name.slice(dotIdx).toLowerCase());
}

export const STATUS_SUMMARY_COLOR_CLASSES: Record<FileGitStatus, string> = {
  M: 'text-[var(--ui-changed)]',
  A: 'text-[var(--ui-ok)]',
  '?': 'text-[var(--ui-ok)]',
  D: 'text-[var(--ui-bad)]',
  R: 'text-[var(--ui-primary)]',
  U: 'text-[var(--ui-bad)]',
};

export function getStatusTextClass(status?: FileGitStatus | null, mutedWhenClean = false): string {
  switch (status) {
    case 'M':
      return 'font-medium text-[var(--ui-changed)]';
    case 'A':
    case '?':
      return 'font-medium text-[var(--ui-ok)]';
    case 'D':
      return 'line-through font-medium text-[var(--ui-bad)]';
    case 'U':
      return 'font-medium text-[var(--ui-bad)]';
    case 'R':
      return 'font-medium text-[var(--ui-primary)]';
    default:
      return mutedWhenClean ? 'text-[var(--ui-soft)]' : 'text-[var(--ui-fg)]';
  }
}

export function getPreviewBadgeLabel(name: string, ext?: string): string | null {
  const lowerExt = (ext || '').toLowerCase();
  const lowerName = name.toLowerCase();
  if (lowerExt === '.html' || lowerExt === '.htm') return 'HTML';
  if (lowerExt === '.svg') return 'SVG';
  if (lowerExt === '.md' || lowerExt === '.mdx' || lowerExt === '.markdown') return 'MD';
  if (lowerExt === '.json' || lowerExt === '.jsonc') return 'JSON';
  if (lowerExt === '.csv' || lowerExt === '.tsv') return 'CSV';
  if (lowerExt === '.pdf') return 'PDF';
  if (lowerName === '.env' || lowerName.startsWith('.env.')) return 'ENV';
  return null;
}

export function splitFilePath(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf('/');
  if (idx === -1) return { name: relPath, dir: '' };
  return { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

export function collectDirsWithChanges(nodes: FileTreeNode[]): string[] {
  const dirs: string[] = [];
  for (const node of nodes) {
    if (node.type === 'dir') {
      if ((node.changedCount ?? 0) > 0 && node.childrenLoaded) {
        dirs.push(node.path);
      }
      if (node.children?.length) {
        dirs.push(...collectDirsWithChanges(node.children));
      }
    }
  }
  return dirs;
}

export function collectPreloadedDirPaths(
  nodes: FileTreeNode[],
  out = new Set<string>(),
): Set<string> {
  for (const node of nodes) {
    if (node.type === 'dir') {
      if (node.childrenLoaded) {
        out.add(node.path);
      }
      if (node.children?.length) {
        collectPreloadedDirPaths(node.children, out);
      }
    }
  }
  return out;
}

export function getAncestorDirPaths(relPath: string, includeSelf = false): string[] {
  const parts = relPath.split('/').filter(Boolean);
  const limit = includeSelf ? parts.length : Math.max(0, parts.length - 1);
  const paths: string[] = [];
  let prefix = '';
  for (let i = 0; i < limit; i += 1) {
    prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
    paths.push(prefix);
  }
  return paths;
}

/** What the context menu needs to know about a tree row. */
export function treeNodeToTarget(node: FileTreeNode): ContextMenuTarget {
  if (node.type === 'dir') return { path: node.path, name: node.name, type: 'dir' };
  return {
    path: node.path,
    name: node.name,
    type: 'file',
    ext: node.ext,
    deleted: node.status === 'D',
    hasDiff: Boolean(node.status),
  };
}

/** Absolute path of a workspace-relative path. */
export function joinRootPath(rootPath: string, relPath: string): string {
  return joinWorkspacePath(rootPath, relPath);
}
