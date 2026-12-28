import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  clearActiveRepoContext,
  getActiveRepoContext,
  setActiveRepoContext,
} from '../../../../src/active-context.mjs';
import { readJsonSafe, writeJsonAtomic } from '../../../../src/json-file.mjs';
import { canonicalPath, isAntigravityConversationPath } from '../../../../src/paths.mjs';
import {
  getSessionsFilePath,
  loadSessionRegistry,
  removeWorkspaceFromSessions,
  resolveActiveSession,
} from '../../../../src/session-tracker.mjs';
import {
  DEFAULT_WORKSPACE_PRESET,
  getWorkspacePreset,
  resetWorkspacePreset,
  saveWorkspacePreset,
} from '../../../../src/workspace-presets.mjs';
import { readBodyJson, sendJson } from '../http.mjs';

const SESSION_SYNC_CACHE_TTL_MS = 2_000;

function formatActiveSession(resolvedSession) {
  if (!resolvedSession) return null;
  return {
    conversationId: resolvedSession.conversationId,
    primaryWorkspace: resolvedSession.primaryWorkspace ?? null,
    workspacePaths: resolvedSession.workspacePaths ?? [],
    modelName: resolvedSession.modelName ?? null,
    lastPromptPreview: resolvedSession.lastPromptPreview ?? '',
    updatedAt: resolvedSession.updatedAt ?? null,
    source: resolvedSession.source,
  };
}

function parseOptionalRev(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

export function registerWorkspaceRoutes(router, ctx) {
  const {
    dataDir,
    appDataDir,
    now,
    resolveRepoContext,
    invalidateGitContextCache,
    syncState,
    issueGitLinksCache,
  } = ctx;
  const sessionSyncCache = new Map();

  function getCachedActiveSession({ conversationId, repoPath, mode }) {
    const sessionsPath = getSessionsFilePath(dataDir);
    let mtimeMs = 0;
    try {
      if (existsSync(sessionsPath)) mtimeMs = statSync(sessionsPath).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    const key = `${mode}::${conversationId || ''}::${repoPath || ''}`;
    const cached = sessionSyncCache.get(key);
    const nowMs = now();
    if (cached && cached.mtimeMs === mtimeMs && nowMs < cached.expiresAt) {
      return cached.activeSession;
    }
    const resolvedSession = resolveActiveSession({
      dataDir,
      appDataDir,
      conversationId,
      repoPath,
      mode,
      now,
    });
    const activeSession = formatActiveSession(resolvedSession);
    if (sessionSyncCache.size >= 24) {
      const oldestKey = sessionSyncCache.keys().next().value;
      if (oldestKey !== undefined) sessionSyncCache.delete(oldestKey);
    }
    sessionSyncCache.set(key, {
      mtimeMs,
      expiresAt: nowMs + SESSION_SYNC_CACHE_TTL_MS,
      activeSession,
    });
    return activeSession;
  }

  function buildPathMatchSet(rawPath) {
    const matchSet = new Set();
    if (typeof rawPath !== 'string' || !rawPath.trim()) return matchSet;
    const trimmed = rawPath.trim();
    matchSet.add(trimmed);
    matchSet.add(resolve(trimmed));
    try {
      matchSet.add(canonicalPath(trimmed));
    } catch {
      // Ignore canonicalization errors for removed paths
    }
    return matchSet;
  }

  function pathMatches(candidate, matchSet) {
    if (typeof candidate !== 'string' || !candidate.trim() || matchSet.size === 0) return false;
    const trimmed = candidate.trim();
    if (matchSet.has(trimmed)) return true;
    if (matchSet.has(resolve(trimmed))) return true;
    try {
      if (matchSet.has(canonicalPath(trimmed))) return true;
    } catch {
      // Ignore canonicalization errors
    }
    return false;
  }

  function listWorkspaces() {
    const activeCtx = getActiveRepoContext({ dataDir });
    let activeRepoPath = null;
    if (activeCtx?.repoPath && existsSync(activeCtx.repoPath)) {
      const normActive = canonicalPath(activeCtx.repoPath);
      if (!isAntigravityConversationPath(normActive, { appDataDir })) {
        activeRepoPath = normActive;
      }
    }
    const recentFile = readJsonSafe(join(dataDir, 'recent_workspaces.json'), null);
    const byPath = new Map();
    const addCandidate = (entry) => {
      if (!entry || typeof entry.repoPath !== 'string' || !entry.repoPath.trim()) return;
      try {
        const norm = canonicalPath(entry.repoPath);
        if (!existsSync(norm)) return;
        if (isAntigravityConversationPath(norm, { appDataDir })) return;
        const prev = byPath.get(norm);
        const updatedAt = typeof entry.updatedAt === 'string' ? entry.updatedAt : '';
        if (!prev || updatedAt > (prev.updatedAt || '')) {
          byPath.set(norm, {
            repoPath: norm,
            remoteSlug: entry.remoteSlug ?? prev?.remoteSlug ?? null,
            updatedAt: updatedAt || prev?.updatedAt || new Date(0).toISOString(),
          });
        }
      } catch {
        // Ignore invalid path entries
      }
    };
    if (activeCtx?.repoPath) addCandidate(activeCtx);
    if (Array.isArray(recentFile?.workspaces)) {
      for (const item of recentFile.workspaces) addCandidate(item);
    }
    const sessionRegistry = loadSessionRegistry({ dataDir, appDataDir });
    for (const sess of sessionRegistry.sessions) {
      if (sess.primaryWorkspace) {
        addCandidate({
          repoPath: sess.primaryWorkspace,
          updatedAt: sess.updatedAt,
        });
      }
    }
    const workspaces = Array.from(byPath.values()).sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
    );
    return { activeRepoPath, workspaces };
  }

  // Workspace & State endpoints
  router.add('GET', '/api/workspaces', async ({ res }) => {
    sendJson(res, 200, listWorkspaces());
    return;
  });

  router.add('GET', '/api/state', async ({ res, url }) => {
    const repoParam = url.searchParams.get('repoPath');
    const state = await resolveRepoContext(repoParam);
    if (state?.git?.repoPath) {
      syncState?.recordGitInfo(state.git.repoPath, state.git);
    }
    sendJson(res, 200, state);
    return;
  });

  // Active conversation lookup (workspace auto-follow in the MCP app, MCP tools).
  // Kept at /api/usage so callers can query active session directly.
  router.add('GET', '/api/usage', async ({ res, url }) => {
    const conversationId = url.searchParams.get('conversationId')?.trim() || null;
    const repoPath = url.searchParams.get('repoPath')?.trim() || null;
    const rawMode = url.searchParams.get('mode')?.trim() || '';
    const mode = rawMode === 'auto' || rawMode === 'workspace' ? rawMode : 'pinned';
    const resolvedSession = resolveActiveSession({
      dataDir,
      appDataDir,
      conversationId,
      repoPath,
      mode,
      now,
    });
    sendJson(res, 200, { activeSession: formatActiveSession(resolvedSession) });
    return;
  });

  // Lightweight unified sync endpoint for MCP App polling: checks in-memory revisions
  // driven by gitWatcher & agentEventWatcher and only resolves full git state when changed.
  router.add('GET', '/api/sync', async ({ res, url }) => {
    const rawRepo = url.searchParams.get('repoPath')?.trim() || null;
    const rawGitRepo = url.searchParams.get('gitRepoPath')?.trim() || null;
    const conversationId = url.searchParams.get('conversationId')?.trim() || null;
    const rawMode = url.searchParams.get('mode')?.trim() || '';
    const mode = rawMode === 'auto' || rawMode === 'workspace' ? rawMode : 'pinned';
    const sinceGitRev = parseOptionalRev(url.searchParams.get('sinceGitRev'));
    const sinceIssuesRev = parseOptionalRev(url.searchParams.get('sinceIssuesRev'));

    let targetRepo = null;
    if (rawRepo) {
      try {
        targetRepo = canonicalPath(rawRepo);
      } catch {
        targetRepo = null;
      }
    }

    let gitRepoPath = null;
    if (rawGitRepo) {
      try {
        gitRepoPath = canonicalPath(rawGitRepo);
      } catch {
        gitRepoPath = null;
      }
    }

    let knownGit = targetRepo ? (syncState?.getKnownGitInfo(targetRepo) ?? null) : null;
    if (targetRepo && !knownGit) {
      const resolved = await resolveRepoContext(targetRepo, {
        includeStatus: false,
        includeMerge: false,
      });
      knownGit = resolved.git;
      syncState?.recordGitInfo(targetRepo, knownGit);
    }
    if (targetRepo) {
      syncState?.touchWatchLease(targetRepo, knownGit);
    }

    let activeRemoteSlug = knownGit?.remoteSlug ?? null;
    if (gitRepoPath && gitRepoPath !== targetRepo) {
      const subMatch = Array.isArray(knownGit?.subRepos)
        ? knownGit.subRepos.find((r) => r.repoPath === gitRepoPath)
        : null;
      if (subMatch?.remoteSlug) {
        activeRemoteSlug = subMatch.remoteSlug;
      } else {
        let subGit = syncState?.getKnownGitInfo(gitRepoPath) ?? null;
        if (!subGit) {
          const resolvedSub = await resolveRepoContext(gitRepoPath, {
            includeStatus: false,
            includeMerge: false,
          });
          subGit = resolvedSub.git;
          syncState?.recordGitInfo(gitRepoPath, subGit);
        }
        activeRemoteSlug = subGit?.remoteSlug ?? activeRemoteSlug;
      }
    }

    const snap = syncState?.getSnapshot({
      repoPath: targetRepo,
      gitRepoPath,
      remoteSlug: activeRemoteSlug,
      sinceGitRev,
      sinceIssuesRev,
    }) ?? {
      gitRev: 0,
      gitChange: null,
      issuesRev: 0,
      issuesInvalidated: null,
    };

    const gitChanged = Boolean(targetRepo && sinceGitRev !== null && snap.gitRev > sinceGitRev);
    const issuesChanged = Boolean(sinceIssuesRev !== null && snap.issuesRev > sinceIssuesRev);

    let freshGit = null;
    if (gitChanged && targetRepo) {
      const { git } = await resolveRepoContext(targetRepo);
      freshGit = git;
      syncState?.recordGitInfo(targetRepo, git);
      syncState?.touchWatchLease(targetRepo, git);
    }

    const activeSession = getCachedActiveSession({
      conversationId,
      repoPath: targetRepo,
      mode,
    });

    sendJson(res, 200, {
      gitRev: snap.gitRev,
      issuesRev: snap.issuesRev,
      changed: {
        git: gitChanged,
        issues: issuesChanged,
      },
      gitChange: gitChanged ? snap.gitChange : null,
      issuesInvalidated: issuesChanged ? snap.issuesInvalidated : null,
      git: freshGit,
      activeSession,
    });
  });

  router.add('POST', '/api/workspace', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const uris = Array.isArray(body.workspaceUris) ? body.workspaceUris : [];
    const rawPath = body.repoPath || uris[0];
    if (!rawPath) {
      invalidateGitContextCache();
      sendJson(res, 200, { git: { isGitRepo: false, repoPath: null } });
      return;
    }
    if (isAntigravityConversationPath(rawPath, { appDataDir })) {
      sendJson(res, 400, {
        error: 'Antigravity 대화(Conversations) 내부 폴더는 워크스페이스로 등록할 수 없습니다.',
      });
      return;
    }
    invalidateGitContextCache();
    const { git: gitInfo } = await resolveRepoContext(rawPath);
    if (gitInfo.repoPath && isAntigravityConversationPath(gitInfo.repoPath, { appDataDir })) {
      sendJson(res, 400, {
        error: 'Antigravity 대화(Conversations) 내부 폴더는 워크스페이스로 등록할 수 없습니다.',
      });
      return;
    }
    if (gitInfo.repoPath) {
      syncState?.recordGitInfo(gitInfo.repoPath, gitInfo);
      syncState?.touchWatchLease(gitInfo.repoPath, gitInfo);
      syncState?.bumpGit(gitInfo.repoPath, { refsChanged: true, workingTreeChanged: true });
    }
    setActiveRepoContext(gitInfo.repoPath, {
      dataDir,
      remoteSlug: gitInfo.remoteSlug,
    });
    if (gitInfo.repoPath) {
      const recentPath = join(dataDir, 'recent_workspaces.json');
      const existingRecent = readJsonSafe(recentPath, { workspaces: [] });
      const filtered = (
        Array.isArray(existingRecent?.workspaces) ? existingRecent.workspaces : []
      ).filter(
        (w) =>
          w &&
          w.repoPath !== gitInfo.repoPath &&
          !isAntigravityConversationPath(w.repoPath, { appDataDir }),
      );
      const nextRecent = [
        {
          repoPath: gitInfo.repoPath,
          remoteSlug: gitInfo.remoteSlug ?? null,
          updatedAt: new Date().toISOString(),
        },
        ...filtered,
      ].slice(0, 20);
      writeJsonAtomic(recentPath, { workspaces: nextRecent });
    }
    const snap = syncState?.getSnapshot({
      repoPath: gitInfo.repoPath ?? null,
      remoteSlug: gitInfo.remoteSlug ?? null,
    });
    const workspacePreset = gitInfo.repoPath
      ? getWorkspacePreset(gitInfo.repoPath, { dataDir })
      : null;
    sendJson(res, 200, {
      git: gitInfo,
      workspacePreset,
      syncRevision: {
        gitRev: snap?.gitRev ?? 0,
        issuesRev: snap?.issuesRev ?? 0,
      },
    });
    return;
  });

  // Workspace view preset & branch rule configuration endpoints
  router.add('GET', '/api/workspace/presets', async ({ res, url }) => {
    const rawRepo = url.searchParams.get('repoPath')?.trim() || '';
    const targetRepo = rawRepo || getActiveRepoContext({ dataDir })?.repoPath || '';
    if (!targetRepo) {
      sendJson(res, 400, { error: 'repoPath is required' });
      return;
    }
    const record = getWorkspacePreset(targetRepo, { dataDir });
    sendJson(res, 200, {
      ...record,
      defaults: DEFAULT_WORKSPACE_PRESET,
    });
    return;
  });

  router.add('PUT', '/api/workspace/presets', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rawRepo =
      typeof body?.repoPath === 'string' && body.repoPath.trim()
        ? body.repoPath.trim()
        : getActiveRepoContext({ dataDir })?.repoPath || '';
    if (!rawRepo) {
      sendJson(res, 400, { error: 'repoPath is required' });
      return;
    }
    const patch = {};
    for (const key of [
      'defaultTab',
      'changeScope',
      'hideTests',
      'aiDeliveryMode',
      'devBranch',
      'mainBranch',
    ]) {
      if (key in body) patch[key] = body[key];
    }
    const saved = saveWorkspacePreset(rawRepo, patch, { dataDir });
    issueGitLinksCache?.clear();
    sendJson(res, 200, {
      ok: true,
      ...saved,
      defaults: DEFAULT_WORKSPACE_PRESET,
    });
    return;
  });

  router.add('DELETE', '/api/workspace/presets', async ({ req, res, url }) => {
    let body = {};
    try {
      body = await readBodyJson(req);
    } catch {
      body = {};
    }
    const rawRepo =
      (typeof body?.repoPath === 'string' && body.repoPath.trim()) ||
      url.searchParams.get('repoPath')?.trim() ||
      getActiveRepoContext({ dataDir })?.repoPath ||
      '';
    if (!rawRepo) {
      sendJson(res, 400, { error: 'repoPath is required' });
      return;
    }
    const reset = resetWorkspacePreset(rawRepo, { dataDir });
    issueGitLinksCache?.clear();
    sendJson(res, 200, {
      ok: true,
      ...reset,
      defaults: DEFAULT_WORKSPACE_PRESET,
    });
    return;
  });

  router.add('DELETE', '/api/workspace', async ({ req, res, url }) => {
    let body = {};
    try {
      body = await readBodyJson(req);
    } catch {
      body = {};
    }
    const rawPath =
      (typeof body?.repoPath === 'string' && body.repoPath.trim()) ||
      url.searchParams.get('repoPath')?.trim() ||
      '';
    if (!rawPath) {
      sendJson(res, 400, { error: 'repoPath is required' });
      return;
    }

    let normTarget = resolve(rawPath);
    try {
      normTarget = canonicalPath(rawPath);
    } catch {
      normTarget = resolve(rawPath);
    }
    const matchSet = buildPathMatchSet(rawPath);

    const recentPath = join(dataDir, 'recent_workspaces.json');
    const existingRecent = readJsonSafe(recentPath, null);
    if (existingRecent && typeof existingRecent === 'object') {
      const prevList = Array.isArray(existingRecent.workspaces) ? existingRecent.workspaces : [];
      const nextRecent = prevList.filter(
        (w) =>
          w &&
          typeof w.repoPath === 'string' &&
          !pathMatches(w.repoPath, matchSet) &&
          !isAntigravityConversationPath(w.repoPath, { appDataDir }),
      );
      writeJsonAtomic(recentPath, { workspaces: nextRecent });
    }

    removeWorkspaceFromSessions(rawPath, { dataDir, appDataDir });

    const activeCtx = getActiveRepoContext({ dataDir });
    let wasActive = false;
    if (activeCtx?.repoPath && pathMatches(activeCtx.repoPath, matchSet)) {
      clearActiveRepoContext({ dataDir });
      wasActive = true;
    }

    invalidateGitContextCache();
    sessionSyncCache.clear();
    syncState?.forgetRepo?.(normTarget);

    sendJson(res, 200, {
      ok: true,
      removedPath: normTarget,
      wasActive,
      ...listWorkspaces(),
    });
    return;
  });
}
