import { readJsonSafe, writeJsonAtomic } from './json-file.mjs';
import {
  canonicalPath,
  getWorkspacePresetsPath,
  isPathInsideDir,
  resolveDataDir,
} from './paths.mjs';

export const VALID_DEFAULT_TABS = Object.freeze(['files', 'issues', 'git-graph', 'memo']);
export const VALID_CHANGE_SCOPES = Object.freeze(['working', 'pr']);
export const VALID_AI_DELIVERY_MODES = Object.freeze(['chat', 'attach', 'new-chat']);

export const DEFAULT_WORKSPACE_PRESET = Object.freeze({
  defaultTab: 'files',
  changeScope: 'working',
  hideTests: false,
  aiDeliveryMode: 'chat',
  devBranch: null,
  mainBranch: null,
});

const SAFE_GIT_REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/@+#-]{1,128}$/;

function createBadRequestError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/**
 * Normalize and validate an optional branch rule name (`devBranch` or `mainBranch`).
 * Empty / whitespace-only values become `null` (meaning automatic detection).
 */
export function normalizeBranchRuleName(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw createBadRequestError('Branch name must be a string or null');
  }
  let clean = raw.trim();
  if (!clean) return null;
  if (clean.startsWith('refs/heads/')) {
    clean = clean.slice('refs/heads/'.length).trim();
  }
  if (!clean) return null;
  if (!SAFE_GIT_REF_RE.test(clean)) {
    throw createBadRequestError(`Invalid branch name: ${clean}`);
  }
  return clean;
}

/**
 * Strictly validate a partial workspace preset patch from an API request.
 */
export function validateWorkspacePresetPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw createBadRequestError('Preset payload must be an object');
  }
  const patch = {};
  if ('defaultTab' in input) {
    if (!VALID_DEFAULT_TABS.includes(input.defaultTab)) {
      throw createBadRequestError(`Invalid defaultTab: ${String(input.defaultTab)}`);
    }
    patch.defaultTab = input.defaultTab;
  }
  if ('changeScope' in input) {
    if (!VALID_CHANGE_SCOPES.includes(input.changeScope)) {
      throw createBadRequestError(`Invalid changeScope: ${String(input.changeScope)}`);
    }
    patch.changeScope = input.changeScope;
  }
  if ('hideTests' in input) {
    if (typeof input.hideTests !== 'boolean') {
      throw createBadRequestError('hideTests must be a boolean');
    }
    patch.hideTests = input.hideTests;
  }
  if ('aiDeliveryMode' in input) {
    if (!VALID_AI_DELIVERY_MODES.includes(input.aiDeliveryMode)) {
      throw createBadRequestError(`Invalid aiDeliveryMode: ${String(input.aiDeliveryMode)}`);
    }
    patch.aiDeliveryMode = input.aiDeliveryMode;
  }
  if ('devBranch' in input) {
    patch.devBranch = normalizeBranchRuleName(input.devBranch);
  }
  if ('mainBranch' in input) {
    patch.mainBranch = normalizeBranchRuleName(input.mainBranch);
  }
  return patch;
}

function normalizeStoredPreset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_WORKSPACE_PRESET };
  }
  const safeBranch = (val) => {
    try {
      return normalizeBranchRuleName(val);
    } catch {
      return null;
    }
  };
  return {
    defaultTab: VALID_DEFAULT_TABS.includes(raw.defaultTab)
      ? raw.defaultTab
      : DEFAULT_WORKSPACE_PRESET.defaultTab,
    changeScope: VALID_CHANGE_SCOPES.includes(raw.changeScope)
      ? raw.changeScope
      : DEFAULT_WORKSPACE_PRESET.changeScope,
    hideTests: typeof raw.hideTests === 'boolean' ? raw.hideTests : false,
    aiDeliveryMode: VALID_AI_DELIVERY_MODES.includes(raw.aiDeliveryMode)
      ? raw.aiDeliveryMode
      : DEFAULT_WORKSPACE_PRESET.aiDeliveryMode,
    devBranch: safeBranch(raw.devBranch),
    mainBranch: safeBranch(raw.mainBranch),
  };
}

function readPresetsStore(dataDir) {
  const raw = readJsonSafe(getWorkspacePresetsPath(dataDir), null);
  const presets =
    raw && typeof raw === 'object' && raw.presets && typeof raw.presets === 'object'
      ? { ...raw.presets }
      : {};
  return { version: 1, presets };
}

function normalizeRepoKey(repoPath) {
  if (typeof repoPath !== 'string' || !repoPath.trim()) {
    throw createBadRequestError('repoPath is required');
  }
  return canonicalPath(repoPath);
}

/**
 * Return the stored preset for `repoPath`, or defaults with `exists: false` when unset.
 */
export function getWorkspacePreset(repoPath, { dataDir = resolveDataDir() } = {}) {
  const canon = normalizeRepoKey(repoPath);
  const store = readPresetsStore(dataDir);
  const stored = store.presets[canon];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return {
      repoPath: canon,
      exists: false,
      isCustomized: false,
      preset: { ...DEFAULT_WORKSPACE_PRESET },
      updatedAt: null,
    };
  }
  const preset = normalizeStoredPreset(stored);
  const updatedAt = typeof stored.updatedAt === 'string' ? stored.updatedAt : null;
  return {
    repoPath: canon,
    exists: true,
    isCustomized: true,
    preset,
    updatedAt,
  };
}

/**
 * Validate and atomically save a workspace preset (merging omitted fields with defaults).
 */
export function saveWorkspacePreset(repoPath, rawPatch, { dataDir = resolveDataDir() } = {}) {
  const canon = normalizeRepoKey(repoPath);
  const patch = validateWorkspacePresetPatch(rawPatch);
  const store = readPresetsStore(dataDir);
  const preset = {
    ...DEFAULT_WORKSPACE_PRESET,
    ...patch,
  };
  const updatedAt = new Date().toISOString();
  store.presets[canon] = {
    ...preset,
    updatedAt,
  };
  writeJsonAtomic(getWorkspacePresetsPath(dataDir), store);
  return {
    repoPath: canon,
    exists: true,
    isCustomized: true,
    preset,
    updatedAt,
  };
}

/**
 * Remove the stored preset for `repoPath`, restoring default behavior.
 */
export function resetWorkspacePreset(repoPath, { dataDir = resolveDataDir() } = {}) {
  const canon = normalizeRepoKey(repoPath);
  const store = readPresetsStore(dataDir);
  if (Object.hasOwn(store.presets, canon)) {
    delete store.presets[canon];
    writeJsonAtomic(getWorkspacePresetsPath(dataDir), store);
  }
  return {
    repoPath: canon,
    exists: false,
    isCustomized: false,
    preset: { ...DEFAULT_WORKSPACE_PRESET },
    updatedAt: null,
  };
}

/**
 * Resolve effective branch rules for a repository path.
 * Checks an exact match first, then inherits from the longest matching parent workspace preset
 * (for multi-repo sub-repositories).
 */
export function resolveEffectiveBranchRules(repoPath, { dataDir = resolveDataDir() } = {}) {
  if (typeof repoPath !== 'string' || !repoPath.trim()) {
    return { devBranch: null, mainBranch: null };
  }
  let canon;
  try {
    canon = canonicalPath(repoPath);
  } catch {
    return { devBranch: null, mainBranch: null };
  }
  const store = readPresetsStore(dataDir);
  const exactRaw = store.presets[canon];
  if (exactRaw && typeof exactRaw === 'object') {
    const exact = normalizeStoredPreset(exactRaw);
    if (exact.devBranch || exact.mainBranch) {
      return { devBranch: exact.devBranch, mainBranch: exact.mainBranch };
    }
  }

  let bestKey = '';
  let bestRules = null;
  for (const [key, rawEntry] of Object.entries(store.presets)) {
    if (key === canon || !rawEntry || typeof rawEntry !== 'object') continue;
    const normalized = normalizeStoredPreset(rawEntry);
    if (!normalized.devBranch && !normalized.mainBranch) continue;
    if (isPathInsideDir(canon, key) && key.length > bestKey.length) {
      bestKey = key;
      bestRules = { devBranch: normalized.devBranch, mainBranch: normalized.mainBranch };
    }
  }
  return bestRules ?? { devBranch: null, mainBranch: null };
}

/**
 * Deterministic cache key fragment representing effective branch rules.
 */
export function getBranchRulesCacheKey(branchRules) {
  const dev = typeof branchRules?.devBranch === 'string' ? branchRules.devBranch : '';
  const main = typeof branchRules?.mainBranch === 'string' ? branchRules.mainBranch : '';
  return `dev=${dev};main=${main}`;
}
