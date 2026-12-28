import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_NAME = 'dev-flow';

const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/;
const CONVERSATION_SUBDIRS = ['brain', 'conversations'];

function isPathWithinDir(targetPath, parentDir) {
  const rel = relative(parentDir, targetPath);
  if (rel === '') return true;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../');
}

function canonicalizeWithExistingAncestor(inputPath) {
  const abs = resolve(inputPath);
  const tail = [];
  let curr = abs;
  while (!existsSync(curr)) {
    const parent = dirname(curr);
    if (parent === curr) break;
    tail.unshift(relative(parent, curr));
    curr = parent;
  }
  let base = curr;
  if (existsSync(curr)) {
    try {
      base = realpathSync(curr);
    } catch {
      base = curr;
    }
  }
  return tail.length > 0 ? join(base, ...tail) : base;
}

export function isPathInsideDir(inputPath, parentDir) {
  if (
    typeof inputPath !== 'string' ||
    !inputPath.trim() ||
    typeof parentDir !== 'string' ||
    !parentDir.trim()
  ) {
    return false;
  }
  let rawTarget = inputPath.trim();
  if (rawTarget.startsWith('file://')) {
    try {
      rawTarget = fileURLToPath(rawTarget);
    } catch {
      return false;
    }
  }
  let rawParent = parentDir.trim();
  if (rawParent.startsWith('file://')) {
    try {
      rawParent = fileURLToPath(rawParent);
    } catch {
      return false;
    }
  }
  const resolvedTarget = resolve(rawTarget);
  const canonTarget = canonicalizeWithExistingAncestor(resolvedTarget);
  const resolvedParent = resolve(rawParent);
  const canonParent = canonicalizeWithExistingAncestor(resolvedParent);
  return (
    isPathWithinDir(canonTarget, canonParent) ||
    isPathWithinDir(resolvedTarget, resolvedParent) ||
    isPathWithinDir(canonTarget, resolvedParent) ||
    isPathWithinDir(resolvedTarget, canonParent)
  );
}

export function isAntigravityConversationPath(
  inputPath,
  { appDataDir = resolveAppDataDir() } = {},
) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) return false;
  return CONVERSATION_SUBDIRS.some((subdir) =>
    isPathInsideDir(inputPath, join(appDataDir, subdir)),
  );
}

export function isSafeId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return false;
  return SAFE_ID_RE.test(trimmed);
}

export function resolveAppDataDir() {
  const envDir = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (envDir) return resolve(envDir);
  return join(homedir(), '.gemini', 'antigravity');
}

export function resolveDataDir(overrideDir) {
  if (overrideDir?.trim()) return resolve(overrideDir.trim());
  const customEnv = (process.env.DEVFLOW_DATA_DIR || process.env.PLUGIN_DATA)?.trim();
  if (customEnv) return resolve(customEnv);
  return join(resolveAppDataDir(), 'plugin_data', PLUGIN_NAME);
}

export function canonicalPath(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new Error('Path must be a non-empty string');
  }
  let raw = inputPath.trim();
  if (raw.startsWith('file://')) {
    raw = fileURLToPath(raw);
  }
  const abs = resolve(raw);
  try {
    if (existsSync(abs)) {
      return realpathSync(abs);
    }
  } catch {
    // Fallback to normalized absolute path when realpath fails.
  }
  return abs;
}

export function getActiveContextPath(dataDir = resolveDataDir()) {
  return join(dataDir, 'active_context.json');
}

export function getIssueDriveLinksPath(dataDir = resolveDataDir()) {
  return join(dataDir, 'issue_drive_links.json');
}

export function getWorkspacePresetsPath(dataDir = resolveDataDir()) {
  return join(dataDir, 'workspace_presets.json');
}
