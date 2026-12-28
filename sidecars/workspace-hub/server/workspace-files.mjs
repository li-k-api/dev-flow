import { existsSync, realpathSync } from 'node:fs';
import {
  readdir as readdirAsync,
  readFile as readFileAsync,
  realpath as realpathAsync,
  stat as statAsync,
} from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { getActiveRepoContext } from '../../../src/active-context.mjs';
import { isGeneratedOrLockPath } from '../../../src/diff-bundle.mjs';
import { canonicalPath } from '../../../src/paths.mjs';

/**
 * Workspace files: safe path resolution inside a workspace root, the file tree and search.
 * Everything here is plain functions over the filesystem; no server state.
 */
const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.turbo',
  'dist',
  'build',
  '.cache',
  'coverage',
]);
const DEFAULT_IGNORED_FILES = new Set(['.DS_Store']);
export const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.avif',
]);
export const HTML_EXTS = new Set(['.html', '.htm']);
export const SVG_EXTS = new Set(['.svg']);
const MARKDOWN_EXTS = new Set(['.md', '.mdx', '.markdown']);
const JSON_EXTS = new Set(['.json', '.jsonc']);
const CSV_EXTS = new Set(['.csv', '.tsv']);
const MAX_DIR_ENTRIES = 5000;
const MAX_AUTO_EXPAND_DIRS = 20;
export const DEFAULT_SEARCH_LIMIT = 100;
export const MAX_SEARCH_LIMIT = 200;
const MAX_SEARCH_SCAN = 100_000;
const SEARCH_TIME_BUDGET_MS = 2000;
export const MIN_CONTENT_QUERY_LEN = 2;
export const DEFAULT_CONTENT_SEARCH_LIMIT = 40;
export const MAX_CONTENT_SEARCH_LIMIT = 80;
const MAX_CONTENT_MATCHES_PER_FILE = 3;
const MAX_CONTENT_FILE_BYTES = 512 * 1024;
const MAX_CONTENT_SCAN_FILES = 2000;
const CONTENT_SEARCH_TIME_BUDGET_MS = 1500;
const CONTENT_READ_CONCURRENCY = 8;

/** Binary when a NUL byte shows up in the first 8 KB, the same rule git uses. */
export function looksBinary(buf) {
  const scanLen = Math.min(buf.length, 8192);
  for (let i = 0; i < scanLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function detectPreviewKind(relPath, ext) {
  const lowerExt = (ext || '').toLowerCase();
  const base = basename(relPath).toLowerCase();
  if (HTML_EXTS.has(lowerExt)) return 'html';
  if (SVG_EXTS.has(lowerExt)) return 'svg';
  if (MARKDOWN_EXTS.has(lowerExt)) return 'markdown';
  if (JSON_EXTS.has(lowerExt)) return 'json';
  if (CSV_EXTS.has(lowerExt)) return 'csv';
  if (base === '.env' || base.startsWith('.env.')) return 'env';
  if (lowerExt === '.pdf') return 'pdf';
  if (IMAGE_EXTS.has(lowerExt)) return 'image';
  return 'none';
}

/** Resolves the workspace a request names, or the last active one when it names none. */
export function createWorkspaceRootResolver(dataDir) {
  function resolveWorkspaceRoot(rawPath) {
    const candidate =
      typeof rawPath === 'string' && rawPath.trim()
        ? canonicalPath(rawPath)
        : getActiveRepoContext({ dataDir })?.repoPath
          ? canonicalPath(getActiveRepoContext({ dataDir }).repoPath)
          : null;
    if (!candidate || !existsSync(candidate)) {
      throw Object.assign(new Error('No active workspace repository'), { status: 400 });
    }
    return realpathSync(candidate);
  }
  return resolveWorkspaceRoot;
}

export function resolveWorkspaceFile(rootReal, relPath, { allowMissing = false } = {}) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
    throw Object.assign(new Error('Invalid file path'), { status: 400 });
  }
  const cleanInput = relPath.replace(/\\/g, '/').trim();
  if (cleanInput.startsWith('/') || isAbsolute(cleanInput)) {
    throw Object.assign(new Error('Absolute paths are not allowed'), { status: 403 });
  }
  if (cleanInput.split('/').includes('..')) {
    throw Object.assign(new Error('Path traversal is not allowed'), { status: 403 });
  }
  const targetAbs = resolve(rootReal, cleanInput);
  const relFromRoot = relative(rootReal, targetAbs);
  if (
    !relFromRoot ||
    relFromRoot === '.' ||
    relFromRoot.startsWith('..') ||
    isAbsolute(relFromRoot)
  ) {
    throw Object.assign(new Error('Path escapes workspace root'), { status: 403 });
  }
  if (existsSync(targetAbs)) {
    const targetReal = realpathSync(targetAbs);
    const realRel = relative(rootReal, targetReal);
    if (realRel.startsWith('..') || isAbsolute(realRel)) {
      throw Object.assign(new Error('Symlink escapes workspace root'), { status: 403 });
    }
    return { targetAbs: targetReal, relPath: relFromRoot.replace(/\\/g, '/') };
  }
  if (!allowMissing) {
    throw Object.assign(new Error('File not found'), { status: 404 });
  }
  return { targetAbs, relPath: relFromRoot.replace(/\\/g, '/') };
}

function sortTreeNodes(nodes) {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const node of nodes) {
    if (node.type === 'dir' && Array.isArray(node.children)) {
      sortTreeNodes(node.children);
    }
  }
}

export function isInsideGitDir(relPath) {
  return normalizeRelPath(relPath).split('/').includes('.git');
}

export function normalizeRelPath(rawPath) {
  return typeof rawPath === 'string' ? rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
}

function isIgnoredRelPath(relPath, includeIgnored = false) {
  if (includeIgnored || !relPath) return false;
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (DEFAULT_IGNORED_DIRS.has(parts[i])) return true;
  }
  const last = parts[parts.length - 1];
  return DEFAULT_IGNORED_DIRS.has(last) || DEFAULT_IGNORED_FILES.has(last);
}

function lookupByPath(map, relPath) {
  return map.get(relPath) ?? map.get(relPath.normalize('NFC'));
}

function buildStatusMap(statusEntries) {
  const statusMap = new Map();
  for (const item of statusEntries) {
    const normPath = normalizeRelPath(item?.path);
    if (!normPath) continue;
    statusMap.set(normPath, item);
    const nfcPath = normPath.normalize('NFC');
    if (!statusMap.has(nfcPath)) {
      statusMap.set(nfcPath, item);
    }
  }
  return statusMap;
}

function computeDirChangedCounts(statusEntries, includeIgnored = false) {
  const counts = new Map();
  const seenStatusPaths = new Set();
  for (const item of statusEntries) {
    const normPath = normalizeRelPath(item?.path);
    if (!normPath) continue;
    const dedupeKey = normPath.normalize('NFC');
    if (seenStatusPaths.has(dedupeKey)) continue;
    seenStatusPaths.add(dedupeKey);
    if (isIgnoredRelPath(normPath, includeIgnored)) continue;
    const parts = normPath.split('/').filter(Boolean);
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      const nfcPrefix = prefix.normalize('NFC');
      counts.set(nfcPrefix, (counts.get(nfcPrefix) || 0) + 1);
    }
  }
  return counts;
}

function countLoadedFiles(nodes) {
  let count = 0;
  for (const node of nodes) {
    if (node.type === 'file') {
      count += 1;
    } else if (node.type === 'dir' && Array.isArray(node.children)) {
      count += countLoadedFiles(node.children);
    }
  }
  return count;
}

export async function listWorkspaceDir(
  rootReal,
  relDir = '',
  {
    includeIgnored = false,
    statusEntries = [],
    statusMap = null,
    dirChangedCounts = null,
    subRepoByRelPath = null,
  } = {},
) {
  const resolvedStatusMap = statusMap ?? buildStatusMap(statusEntries);
  const counts = dirChangedCounts ?? computeDirChangedCounts(statusEntries, includeIgnored);

  if (typeof relDir !== 'string' || relDir.includes('\0')) {
    throw Object.assign(new Error('Invalid file path'), { status: 400 });
  }
  const rawInput = relDir.replace(/\\/g, '/').trim();
  if (rawInput.startsWith('/') || isAbsolute(rawInput)) {
    throw Object.assign(new Error('Absolute paths are not allowed'), { status: 403 });
  }
  const trimmedInput = rawInput.replace(/\/+$/, '');
  let normalizedDir = '';
  let dirAbs = rootReal;
  if (trimmedInput) {
    if (trimmedInput.split('/').includes('..')) {
      throw Object.assign(new Error('Path traversal is not allowed'), { status: 403 });
    }
    const targetAbs = resolve(rootReal, trimmedInput);
    const relFromRoot = relative(rootReal, targetAbs);
    if (
      !relFromRoot ||
      relFromRoot === '.' ||
      relFromRoot.startsWith('..') ||
      isAbsolute(relFromRoot)
    ) {
      throw Object.assign(new Error('Path escapes workspace root'), { status: 403 });
    }
    normalizedDir = relFromRoot.replace(/\\/g, '/');
    dirAbs = targetAbs;
  }

  let dirExists = false;
  let dirStat = null;
  try {
    dirStat = await statAsync(dirAbs);
    dirExists = true;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      dirExists = false;
    } else {
      throw err;
    }
  }

  if (dirExists) {
    if (trimmedInput) {
      const targetReal = await realpathAsync(dirAbs);
      const realRel = relative(rootReal, targetReal);
      if (realRel.startsWith('..') || isAbsolute(realRel)) {
        throw Object.assign(new Error('Symlink escapes workspace root'), { status: 403 });
      }
      dirAbs = targetReal;
    }
    if (!dirStat.isDirectory()) {
      throw Object.assign(new Error('Path is not a directory'), { status: 400 });
    }
  } else {
    const dirPrefix = normalizedDir ? `${normalizedDir}/` : '';
    const hasDeletedDescendants = statusEntries.some((item) => {
      if (item?.status !== 'D') return false;
      const itemPath = normalizeRelPath(item.path);
      return (
        Boolean(itemPath) &&
        !isIgnoredRelPath(itemPath, includeIgnored) &&
        (dirPrefix ? itemPath.startsWith(dirPrefix) : true)
      );
    });
    if (!hasDeletedDescendants) {
      throw Object.assign(new Error('Directory not found'), { status: 404 });
    }
  }

  const entries = [];
  const seenNames = new Set();

  if (dirExists) {
    let dirItems = [];
    try {
      dirItems = await readdirAsync(dirAbs, { withFileTypes: true });
    } catch {
      dirItems = [];
    }
    for (const entry of dirItems) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const relPath = normalizedDir ? `${normalizedDir}/${name}` : name;
      if (entry.isDirectory()) {
        if (!includeIgnored && DEFAULT_IGNORED_DIRS.has(name)) continue;
        seenNames.add(name);
        seenNames.add(name.normalize('NFC'));
        const sr = subRepoByRelPath?.get(relPath);
        const dirNode = {
          name,
          path: relPath,
          type: 'dir',
          changedCount: lookupByPath(counts, relPath) ?? 0,
          childrenLoaded: false,
        };
        if (sr) {
          dirNode.gitRepo = {
            relPath: sr.relPath,
            branch: sr.branch ?? null,
            dirtyCount: sr.dirtyCount ?? 0,
            remoteSlug: sr.remoteSlug ?? null,
          };
        }
        entries.push(dirNode);
      } else if (entry.isFile()) {
        if (!includeIgnored && DEFAULT_IGNORED_FILES.has(name)) continue;
        seenNames.add(name);
        seenNames.add(name.normalize('NFC'));
        const st = lookupByPath(resolvedStatusMap, relPath);
        entries.push({
          name,
          path: relPath,
          type: 'file',
          ext: extname(name).toLowerCase(),
          status: st?.status ?? null,
          staged: Boolean(st?.staged),
          unstaged: Boolean(st?.unstaged),
          additions: st?.additions ?? null,
          deletions: st?.deletions ?? null,
        });
      }
    }
  }

  // Synthesize deleted files (and missing deleted parent directories) at this depth
  const dirPrefix = normalizedDir ? `${normalizedDir}/` : '';
  for (const item of statusEntries) {
    if (item?.status !== 'D' || !item.path) continue;
    const itemPath = normalizeRelPath(item.path);
    if (!itemPath || isIgnoredRelPath(itemPath, includeIgnored)) continue;
    if (dirPrefix && !itemPath.startsWith(dirPrefix)) continue;
    const rest = dirPrefix ? itemPath.slice(dirPrefix.length) : itemPath;
    if (!rest) continue;
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) {
      if (!seenNames.has(rest) && !seenNames.has(rest.normalize('NFC'))) {
        seenNames.add(rest);
        seenNames.add(rest.normalize('NFC'));
        entries.push({
          name: rest,
          path: itemPath,
          type: 'file',
          ext: extname(rest).toLowerCase(),
          status: item.status,
          staged: Boolean(item.staged),
          unstaged: Boolean(item.unstaged),
          additions: item.additions ?? null,
          deletions: item.deletions ?? null,
        });
      }
    } else {
      const subDirName = rest.slice(0, slashIdx);
      if (!seenNames.has(subDirName) && !seenNames.has(subDirName.normalize('NFC'))) {
        seenNames.add(subDirName);
        seenNames.add(subDirName.normalize('NFC'));
        const subDirPath = normalizedDir ? `${normalizedDir}/${subDirName}` : subDirName;
        const sr = subRepoByRelPath?.get(subDirPath);
        const dirNode = {
          name: subDirName,
          path: subDirPath,
          type: 'dir',
          changedCount: lookupByPath(counts, subDirPath) ?? 0,
          childrenLoaded: false,
        };
        if (sr) {
          dirNode.gitRepo = {
            relPath: sr.relPath,
            branch: sr.branch ?? null,
            dirtyCount: sr.dirtyCount ?? 0,
            remoteSlug: sr.remoteSlug ?? null,
          };
        }
        entries.push(dirNode);
      }
    }
  }

  sortTreeNodes(entries);

  let truncated = false;
  let finalEntries = entries;
  if (entries.length > MAX_DIR_ENTRIES) {
    finalEntries = entries.slice(0, MAX_DIR_ENTRIES);
    truncated = true;
  }

  return {
    dir: normalizedDir,
    entries: finalEntries,
    truncated,
  };
}

export async function buildWorkspaceFileTree(
  rootReal,
  { includeIgnored = false, statusEntries = [], subRepoByRelPath = null } = {},
) {
  const statusMap = buildStatusMap(statusEntries);
  const dirChangedCounts = computeDirChangedCounts(statusEntries, includeIgnored);
  const rootListing = await listWorkspaceDir(rootReal, '', {
    includeIgnored,
    statusEntries,
    statusMap,
    dirChangedCounts,
    subRepoByRelPath,
  });

  // Pre-load only directories containing changed files (parallel BFS up to MAX_AUTO_EXPAND_DIRS)
  let frontier = rootListing.entries.filter((n) => n.type === 'dir' && (n.changedCount ?? 0) > 0);
  let loadedDirCount = 0;
  while (frontier.length > 0 && loadedDirCount < MAX_AUTO_EXPAND_DIRS) {
    const batch = frontier.slice(0, MAX_AUTO_EXPAND_DIRS - loadedDirCount);
    const remaining = frontier.slice(batch.length);
    loadedDirCount += batch.length;
    const childGroups = await Promise.all(
      batch.map(async (dirNode) => {
        try {
          const sub = await listWorkspaceDir(rootReal, dirNode.path, {
            includeIgnored,
            statusEntries,
            statusMap,
            dirChangedCounts,
            subRepoByRelPath,
          });
          dirNode.children = sub.entries;
          dirNode.childrenLoaded = true;
          dirNode.truncated = sub.truncated;
          return sub.entries.filter((c) => c.type === 'dir' && (c.changedCount ?? 0) > 0);
        } catch {
          // Leave unreadable directory unloaded
          return [];
        }
      }),
    );
    frontier = [...remaining, ...childGroups.flat()];
  }

  const totalFiles = countLoadedFiles(rootListing.entries);

  const changedFiles = [...statusEntries]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((f) => ({
      path: f.path,
      oldPath: f.oldPath ?? null,
      status: f.status,
      staged: Boolean(f.staged),
      unstaged: Boolean(f.unstaged),
      additions: f.additions ?? null,
      deletions: f.deletions ?? null,
      ...(f.subRepo ? { subRepo: f.subRepo } : {}),
    }));

  return {
    rootPath: rootReal,
    totalFiles,
    changedFiles,
    tree: rootListing.entries,
    truncated: rootListing.truncated,
  };
}

export async function searchWorkspaceFiles(
  rootReal,
  rawQuery,
  { includeIgnored = false, statusEntries = [], limit = DEFAULT_SEARCH_LIMIT } = {},
) {
  const trimmedQuery = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!trimmedQuery) {
    return { query: '', results: [], truncated: false };
  }
  const queryLower = trimmedQuery.toLowerCase();
  const parsedLimit = Number(limit);
  const maxResults =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(Math.trunc(parsedLimit), MAX_SEARCH_LIMIT)
      : DEFAULT_SEARCH_LIMIT;

  const statusMap = buildStatusMap(statusEntries);
  const dirChangedCounts = computeDirChangedCounts(statusEntries, includeIgnored);
  const results = [];
  const seenPaths = new Set();
  const queue = [{ dirAbs: rootReal, relPrefix: '' }];
  let scanned = 0;
  let truncated = false;
  const deadline = Date.now() + SEARCH_TIME_BUDGET_MS;

  function pushResult(entry) {
    if (results.length >= maxResults) {
      truncated = true;
      return false;
    }
    results.push(entry);
    return true;
  }

  while (queue.length > 0) {
    if (scanned >= MAX_SEARCH_SCAN || Date.now() >= deadline) {
      truncated = true;
      break;
    }
    const { dirAbs, relPrefix } = queue.shift();
    let dirEntries;
    try {
      dirEntries = await readdirAsync(dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirEntries.sort((a, b) => {
      const aDir = a.isDirectory() ? 0 : 1;
      const bDir = b.isDirectory() ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return a.name.localeCompare(b.name);
    });

    for (const entry of dirEntries) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      if (entry.isDirectory()) {
        if (!includeIgnored && DEFAULT_IGNORED_DIRS.has(name)) continue;
        scanned += 1;
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;
        seenPaths.add(relPath);
        seenPaths.add(relPath.normalize('NFC'));
        if (name.toLowerCase().includes(queryLower) || relPath.toLowerCase().includes(queryLower)) {
          const added = pushResult({
            name,
            path: relPath,
            type: 'dir',
            changedCount: lookupByPath(dirChangedCounts, relPath) ?? 0,
          });
          if (!added) break;
        }
        queue.push({ dirAbs: join(dirAbs, name), relPrefix: relPath });
      } else if (entry.isFile()) {
        if (!includeIgnored && DEFAULT_IGNORED_FILES.has(name)) continue;
        scanned += 1;
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;
        seenPaths.add(relPath);
        seenPaths.add(relPath.normalize('NFC'));
        if (name.toLowerCase().includes(queryLower) || relPath.toLowerCase().includes(queryLower)) {
          const st = lookupByPath(statusMap, relPath);
          const added = pushResult({
            name,
            path: relPath,
            type: 'file',
            ext: extname(name).toLowerCase(),
            status: st?.status ?? null,
            staged: Boolean(st?.staged),
            unstaged: Boolean(st?.unstaged),
            additions: st?.additions ?? null,
            deletions: st?.deletions ?? null,
          });
          if (!added) break;
        }
      }
      if (scanned >= MAX_SEARCH_SCAN || Date.now() >= deadline) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  if (!truncated) {
    const sortedDeleted = statusEntries
      .filter((item) => item?.status === 'D' && item.path)
      .sort((a, b) => a.path.localeCompare(b.path));
    for (const item of sortedDeleted) {
      const normPath = normalizeRelPath(item.path);
      if (!normPath || isIgnoredRelPath(normPath, includeIgnored)) continue;
      const parts = normPath.split('/').filter(Boolean);
      let prefix = '';
      for (let i = 0; i < parts.length - 1; i += 1) {
        const seg = parts[i];
        prefix = prefix ? `${prefix}/${seg}` : seg;
        const nfcPrefix = prefix.normalize('NFC');
        if (!seenPaths.has(prefix) && !seenPaths.has(nfcPrefix)) {
          seenPaths.add(prefix);
          seenPaths.add(nfcPrefix);
          if (seg.toLowerCase().includes(queryLower) || prefix.toLowerCase().includes(queryLower)) {
            const added = pushResult({
              name: seg,
              path: prefix,
              type: 'dir',
              changedCount: lookupByPath(dirChangedCounts, prefix) ?? 0,
            });
            if (!added) break;
          }
        }
      }
      if (truncated) break;

      const nfcNormPath = normPath.normalize('NFC');
      if (!seenPaths.has(normPath) && !seenPaths.has(nfcNormPath)) {
        seenPaths.add(normPath);
        seenPaths.add(nfcNormPath);
        const fileName = parts[parts.length - 1];
        if (
          fileName.toLowerCase().includes(queryLower) ||
          normPath.toLowerCase().includes(queryLower)
        ) {
          const added = pushResult({
            name: fileName,
            path: normPath,
            type: 'file',
            ext: extname(fileName).toLowerCase(),
            status: item.status,
            staged: Boolean(item.staged),
            unstaged: Boolean(item.unstaged),
            additions: item.additions ?? null,
            deletions: item.deletions ?? null,
          });
          if (!added) break;
        }
      }
    }
  }

  return {
    query: trimmedQuery,
    results,
    truncated,
  };
}

function buildContentPreview(lineText, matchIdx, matchLen, maxLen = 140) {
  const trimmedLeading = lineText.length - lineText.trimStart().length;
  const trimmed = lineText.trim();
  const adjIdx = Math.max(0, matchIdx - trimmedLeading);
  if (trimmed.length <= maxLen) {
    return {
      preview: trimmed,
      matchStart: Math.min(adjIdx, trimmed.length),
      matchEnd: Math.min(adjIdx + matchLen, trimmed.length),
    };
  }
  const half = Math.max(20, Math.floor((maxLen - matchLen) / 2));
  let start = Math.max(0, adjIdx - half);
  const end = Math.min(trimmed.length, start + maxLen);
  if (end - start < maxLen) {
    start = Math.max(0, end - maxLen);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < trimmed.length ? '…' : '';
  const preview = `${prefix}${trimmed.slice(start, end)}${suffix}`;
  const matchStart = prefix.length + (adjIdx - start);
  const matchEnd = Math.min(preview.length - suffix.length, matchStart + matchLen);
  return { preview, matchStart, matchEnd };
}

/**
 * Bounded workspace-wide text content search for the command palette.
 * Skips ignored dirs, symlinks, generated/lock files, binaries, and files > 512 KB.
 */
export async function searchWorkspaceContent(
  rootReal,
  rawQuery,
  {
    includeIgnored = false,
    statusEntries = [],
    limit = DEFAULT_CONTENT_SEARCH_LIMIT,
    maxMatchesPerFile = MAX_CONTENT_MATCHES_PER_FILE,
    maxFileBytes = MAX_CONTENT_FILE_BYTES,
    maxScanFiles = MAX_CONTENT_SCAN_FILES,
    timeBudgetMs = CONTENT_SEARCH_TIME_BUDGET_MS,
  } = {},
) {
  const trimmedQuery = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (trimmedQuery.length < MIN_CONTENT_QUERY_LEN) {
    return { query: trimmedQuery, results: [], truncated: false, scannedFiles: 0 };
  }
  const queryLower = trimmedQuery.toLowerCase();
  const parsedLimit = Number(limit);
  const maxResults =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(Math.trunc(parsedLimit), MAX_CONTENT_SEARCH_LIMIT)
      : DEFAULT_CONTENT_SEARCH_LIMIT;
  const perFileCap = Math.max(1, Math.min(10, Math.trunc(maxMatchesPerFile) || 3));
  const deadline = Date.now() + Math.max(100, timeBudgetMs);

  const statusMap = buildStatusMap(statusEntries);
  const queue = [{ dirAbs: rootReal, relPrefix: '' }];
  const candidateFiles = [];
  let truncated = false;

  // Phase 1: Collect candidate file paths within scan/time budget.
  while (queue.length > 0 && candidateFiles.length < maxScanFiles) {
    if (Date.now() >= deadline) {
      truncated = true;
      break;
    }
    const { dirAbs, relPrefix } = queue.shift();
    let dirEntries;
    try {
      dirEntries = await readdirAsync(dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirEntries.sort((a, b) => {
      const aDir = a.isDirectory() ? 0 : 1;
      const bDir = b.isDirectory() ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return a.name.localeCompare(b.name);
    });

    for (const entry of dirEntries) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (entry.isDirectory()) {
        if (!includeIgnored && DEFAULT_IGNORED_DIRS.has(name)) continue;
        queue.push({ dirAbs: join(dirAbs, name), relPrefix: relPath });
      } else if (entry.isFile()) {
        if (!includeIgnored && DEFAULT_IGNORED_FILES.has(name)) continue;
        if (!includeIgnored && isGeneratedOrLockPath(relPath)) continue;
        candidateFiles.push({
          absPath: join(dirAbs, name),
          relPath,
          name,
        });
        if (candidateFiles.length >= maxScanFiles) {
          truncated = true;
          break;
        }
      }
    }
  }

  // Phase 2: Bounded concurrent read & case-insensitive substring scan.
  const results = [];
  let scannedFiles = 0;
  let nextIdx = 0;
  let stopped = false;

  async function worker() {
    while (!stopped) {
      if (results.length >= maxResults || Date.now() >= deadline) {
        truncated = true;
        stopped = true;
        return;
      }
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= candidateFiles.length) return;

      const file = candidateFiles[idx];
      let st;
      try {
        st = await statAsync(file.absPath);
      } catch {
        continue;
      }
      if (!st.isFile() || st.size === 0 || st.size > maxFileBytes) continue;

      let buf;
      try {
        buf = await readFileAsync(file.absPath);
      } catch {
        continue;
      }
      scannedFiles += 1;
      if (looksBinary(buf)) continue;

      const text = buf.toString('utf-8');
      if (!text.toLowerCase().includes(queryLower)) continue;

      const fileStatus = lookupByPath(statusMap, file.relPath);
      const lines = text.split(/\r?\n/);
      let fileMatches = 0;
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const lineText = lines[lineIdx];
        const colIdx = lineText.toLowerCase().indexOf(queryLower);
        if (colIdx === -1) continue;
        const { preview, matchStart, matchEnd } = buildContentPreview(
          lineText,
          colIdx,
          trimmedQuery.length,
        );
        if (results.length >= maxResults) {
          truncated = true;
          stopped = true;
          return;
        }
        results.push({
          path: file.relPath,
          name: file.name,
          line: lineIdx + 1,
          column: colIdx + 1,
          preview,
          matchStart,
          matchEnd,
          status: fileStatus?.status ?? null,
        });
        fileMatches += 1;
        if (fileMatches >= perFileCap) break;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONTENT_READ_CONCURRENCY, candidateFiles.length) }, () =>
      worker(),
    ),
  );

  results.sort((a, b) => {
    const pCmp = a.path.localeCompare(b.path);
    if (pCmp !== 0) return pCmp;
    return a.line - b.line;
  });

  return {
    query: trimmedQuery,
    results,
    truncated,
    scannedFiles,
  };
}
