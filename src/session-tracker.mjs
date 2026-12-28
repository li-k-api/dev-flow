import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe, writeJsonAtomic } from './json-file.mjs';
import {
  canonicalPath,
  isAntigravityConversationPath,
  isSafeId,
  resolveAppDataDir,
  resolveDataDir,
} from './paths.mjs';

const SESSIONS_FILENAME = 'sessions.json';
const MAX_TRACKED_SESSIONS = 30;
const TRANSCRIPT_FALLBACK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function getSessionsFilePath(dataDir = resolveDataDir()) {
  return join(dataDir, SESSIONS_FILENAME);
}

function sanitizePromptPreview(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let text = raw;
  const userReqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReqMatch) {
    text = userReqMatch[1];
  } else {
    text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*/i, '');
  }
  text = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 80) {
    return `${text.slice(0, 77).trimEnd()}...`;
  }
  return text;
}

function normalizeWorkspacePaths(workspacePaths, cwd, { appDataDir = resolveAppDataDir() } = {}) {
  const candidates = [];
  if (Array.isArray(workspacePaths)) {
    for (const item of workspacePaths) {
      if (typeof item === 'string' && item.trim()) {
        candidates.push(item.trim());
      }
    }
  }
  if (candidates.length === 0 && typeof cwd === 'string' && cwd.trim()) {
    candidates.push(cwd.trim());
  }

  const rawCount = candidates.length;
  const seen = new Set();
  const workspaces = [];
  for (const raw of candidates) {
    let norm = raw;
    try {
      norm = canonicalPath(raw);
    } catch {
      continue;
    }
    if (isAntigravityConversationPath(norm, { appDataDir })) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      workspaces.push(norm);
    }
  }
  return { rawCount, workspaces };
}

function normalizeStoredSession(convId, entry, { appDataDir = resolveAppDataDir() } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const id =
    typeof entry.conversationId === 'string' && isSafeId(entry.conversationId)
      ? entry.conversationId.trim()
      : convId;
  if (!id || !isSafeId(id)) return null;

  const workspacePaths = Array.isArray(entry.workspacePaths)
    ? entry.workspacePaths.filter(
        (p) =>
          typeof p === 'string' &&
          p.trim() &&
          !isAntigravityConversationPath(p.trim(), { appDataDir }),
      )
    : [];
  const rawPrimary =
    typeof entry.primaryWorkspace === 'string' && entry.primaryWorkspace.trim()
      ? entry.primaryWorkspace.trim()
      : null;
  const primaryWorkspace =
    rawPrimary && !isAntigravityConversationPath(rawPrimary, { appDataDir })
      ? rawPrimary
      : (workspacePaths[0] ?? null);

  return {
    conversationId: id,
    workspacePaths,
    primaryWorkspace,
    transcriptPath:
      typeof entry.transcriptPath === 'string' && entry.transcriptPath.trim()
        ? entry.transcriptPath.trim()
        : null,
    modelName:
      typeof entry.modelName === 'string' && entry.modelName.trim() ? entry.modelName.trim() : null,
    lastPromptPreview: typeof entry.lastPromptPreview === 'string' ? entry.lastPromptPreview : '',
    lastEvent:
      typeof entry.lastEvent === 'string' && entry.lastEvent.trim() ? entry.lastEvent.trim() : null,
    updatedAt:
      typeof entry.updatedAt === 'string' && entry.updatedAt.trim()
        ? entry.updatedAt.trim()
        : new Date(0).toISOString(),
  };
}

export function loadSessionRegistry({
  dataDir = resolveDataDir(),
  appDataDir = resolveAppDataDir(),
} = {}) {
  const filePath = getSessionsFilePath(dataDir);
  const raw = readJsonSafe(filePath, null);
  if (!raw || typeof raw !== 'object') {
    return {
      latestConversationId: null,
      updatedAt: null,
      sessions: [],
    };
  }

  const sessionsMap = raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {};
  const list = [];
  for (const [key, entry] of Object.entries(sessionsMap)) {
    const norm = normalizeStoredSession(key, entry, { appDataDir });
    if (norm && (norm.workspacePaths.length > 0 || norm.primaryWorkspace)) {
      list.push(norm);
    }
  }

  list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  const rawLatestId =
    typeof raw.latestConversationId === 'string' && isSafeId(raw.latestConversationId)
      ? raw.latestConversationId.trim()
      : null;
  const latestId =
    rawLatestId && list.some((s) => s.conversationId === rawLatestId)
      ? rawLatestId
      : (list[0]?.conversationId ?? null);

  return {
    latestConversationId: latestId,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : (list[0]?.updatedAt ?? null),
    sessions: list,
  };
}

export function recordHookSessionEvent(
  payload,
  { dataDir = resolveDataDir(), appDataDir = resolveAppDataDir(), now = Date.now } = {},
) {
  const rawConvId =
    typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
  if (!rawConvId || !isSafeId(rawConvId)) {
    return null;
  }

  const { rawCount, workspaces: incomingWorkspaces } = normalizeWorkspacePaths(
    payload.workspacePaths,
    payload.cwd,
    { appDataDir },
  );
  if (rawCount > 0 && incomingWorkspaces.length === 0) {
    return null;
  }

  const filePath = getSessionsFilePath(dataDir);
  const existingDoc = readJsonSafe(filePath, null);
  const sessionsObj =
    existingDoc &&
    typeof existingDoc === 'object' &&
    existingDoc.sessions &&
    typeof existingDoc.sessions === 'object'
      ? { ...existingDoc.sessions }
      : {};

  const prev = normalizeStoredSession(rawConvId, sessionsObj[rawConvId], { appDataDir });
  const workspacePaths =
    incomingWorkspaces.length > 0 ? incomingWorkspaces : (prev?.workspacePaths ?? []);
  if (workspacePaths.length === 0) {
    return null;
  }
  const primaryWorkspace = workspacePaths[0] ?? prev?.primaryWorkspace ?? null;

  const incomingTranscript =
    typeof payload.transcriptPath === 'string' && payload.transcriptPath.trim()
      ? payload.transcriptPath.trim()
      : null;
  const transcriptPath = incomingTranscript ?? prev?.transcriptPath ?? null;

  const incomingModel =
    typeof payload.modelName === 'string' && payload.modelName.trim()
      ? payload.modelName.trim()
      : null;
  const modelName = incomingModel ?? prev?.modelName ?? null;

  const incomingPreview = sanitizePromptPreview(payload.lastUserInput);
  const lastPromptPreview = incomingPreview || prev?.lastPromptPreview || '';

  const rawEventName =
    typeof payload?.hookEventName === 'string' && payload.hookEventName.trim()
      ? payload.hookEventName.trim()
      : typeof payload?.hook_event_name === 'string' && payload.hook_event_name.trim()
        ? payload.hook_event_name.trim()
        : null;
  const rawInvocationNum = payload?.invocationNum ?? payload?.invocation_num;
  const invocationNum =
    typeof rawInvocationNum === 'number' && Number.isFinite(rawInvocationNum)
      ? rawInvocationNum
      : null;
  const lastEvent = rawEventName ?? prev?.lastEvent ?? null;

  const isSameWorkspaces =
    Boolean(prev) &&
    prev.workspacePaths.length === workspacePaths.length &&
    prev.workspacePaths.every((p, idx) => p === workspacePaths[idx]);
  const isSameSessionInfo =
    isSameWorkspaces &&
    prev.primaryWorkspace === primaryWorkspace &&
    prev.transcriptPath === transcriptPath &&
    prev.modelName === modelName &&
    prev.lastPromptPreview === lastPromptPreview &&
    existingDoc?.latestConversationId === rawConvId;

  if (
    rawEventName === 'PreInvocation' &&
    isSameSessionInfo &&
    ((invocationNum !== null && invocationNum > 0) || prev.lastEvent === 'PreInvocation')
  ) {
    return prev;
  }

  const updatedAt = new Date(now()).toISOString();
  const nextRecord = {
    conversationId: rawConvId,
    workspacePaths,
    primaryWorkspace,
    transcriptPath,
    modelName,
    lastPromptPreview,
    lastEvent,
    updatedAt,
  };

  sessionsObj[rawConvId] = nextRecord;

  const sortedEntries = Object.entries(sessionsObj)
    .map(([key, val]) => normalizeStoredSession(key, val, { appDataDir }))
    .filter((item) => item && (item.workspacePaths.length > 0 || item.primaryWorkspace))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, MAX_TRACKED_SESSIONS);

  const prunedSessions = {};
  for (const item of sortedEntries) {
    prunedSessions[item.conversationId] = item;
  }

  const doc = {
    schemaVersion: 1,
    latestConversationId: rawConvId,
    updatedAt,
    sessions: prunedSessions,
  };

  writeJsonAtomic(filePath, doc);
  return nextRecord;
}

function buildWorkspaceMatchSet(inputPath) {
  const matchSet = new Set();
  if (typeof inputPath !== 'string' || !inputPath.trim()) return matchSet;
  let raw = inputPath.trim();
  matchSet.add(raw);
  if (raw.startsWith('file://')) {
    try {
      raw = fileURLToPath(raw);
      matchSet.add(raw);
    } catch {
      return matchSet;
    }
  }
  matchSet.add(resolve(raw));
  try {
    matchSet.add(canonicalPath(raw));
  } catch {
    // Ignore canonicalization errors for removed paths
  }
  return matchSet;
}

function pathMatchesWorkspaceSet(candidate, matchSet) {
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

export function removeWorkspaceFromSessions(
  repoPath,
  { dataDir = resolveDataDir(), appDataDir = resolveAppDataDir() } = {},
) {
  const matchSet = buildWorkspaceMatchSet(repoPath);
  if (matchSet.size === 0) {
    return { removedSessions: 0, updatedSessions: 0 };
  }

  const filePath = getSessionsFilePath(dataDir);
  const existingDoc = readJsonSafe(filePath, null);
  if (!existingDoc || typeof existingDoc !== 'object') {
    return { removedSessions: 0, updatedSessions: 0 };
  }

  const rawSessions =
    existingDoc.sessions && typeof existingDoc.sessions === 'object' ? existingDoc.sessions : {};
  const nextList = [];
  let removedSessions = 0;
  let updatedSessions = 0;
  let changed = false;

  for (const [key, val] of Object.entries(rawSessions)) {
    const rawPaths = Array.isArray(val?.workspacePaths) ? val.workspacePaths : [];
    const norm = normalizeStoredSession(key, val, { appDataDir });
    if (!norm) {
      changed = true;
      continue;
    }
    const hadLegacyConvPath =
      rawPaths.length !== norm.workspacePaths.length ||
      (typeof val?.primaryWorkspace === 'string' &&
        val.primaryWorkspace.trim() !== (norm.primaryWorkspace ?? ''));

    const filteredPaths = norm.workspacePaths.filter((p) => !pathMatchesWorkspaceSet(p, matchSet));
    const primaryMatches =
      norm.primaryWorkspace && pathMatchesWorkspaceSet(norm.primaryWorkspace, matchSet);

    if (filteredPaths.length === 0 && (primaryMatches || !norm.primaryWorkspace)) {
      removedSessions += 1;
      changed = true;
      continue;
    }

    if (
      filteredPaths.length !== norm.workspacePaths.length ||
      primaryMatches ||
      hadLegacyConvPath
    ) {
      const nextPrimary = primaryMatches ? (filteredPaths[0] ?? null) : norm.primaryWorkspace;
      if (filteredPaths.length !== norm.workspacePaths.length || primaryMatches) {
        updatedSessions += 1;
      }
      changed = true;
      nextList.push({
        ...norm,
        workspacePaths: filteredPaths,
        primaryWorkspace: nextPrimary,
      });
    } else {
      nextList.push(norm);
    }
  }

  nextList.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  const nextSessionsObj = {};
  for (const item of nextList) {
    nextSessionsObj[item.conversationId] = item;
  }

  const prevLatest =
    typeof existingDoc.latestConversationId === 'string' &&
    isSafeId(existingDoc.latestConversationId)
      ? existingDoc.latestConversationId.trim()
      : null;
  const nextLatest =
    prevLatest && nextList.some((s) => s.conversationId === prevLatest)
      ? prevLatest
      : (nextList[0]?.conversationId ?? null);

  if (nextLatest !== prevLatest) {
    changed = true;
  }

  if (changed) {
    writeJsonAtomic(filePath, {
      schemaVersion: 1,
      latestConversationId: nextLatest,
      updatedAt: nextList[0]?.updatedAt ?? new Date().toISOString(),
      sessions: nextSessionsObj,
    });
  }

  return { removedSessions, updatedSessions };
}

export function findLatestTranscriptFallback({
  appDataDir = resolveAppDataDir(),
  now = Date.now,
  fsOps = { existsSync, readdirSync, statSync },
} = {}) {
  const brainDir = join(appDataDir, 'brain');
  if (!fsOps.existsSync(brainDir)) return null;

  let entries = [];
  try {
    entries = fsOps.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const nowMs = now();
  let best = null;

  for (const entry of entries) {
    const isDir = typeof entry.isDirectory === 'function' ? entry.isDirectory() : true;
    if (!isDir) continue;
    const convId = entry.name;
    if (!isSafeId(convId)) continue;

    const transcriptPath = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fsOps.existsSync(transcriptPath)) continue;

    let stat;
    try {
      stat = fsOps.statSync(transcriptPath);
    } catch {
      continue;
    }

    if (!stat || stat.size <= 0) continue;
    if (nowMs - stat.mtimeMs > TRANSCRIPT_FALLBACK_MAX_AGE_MS) continue;
    if (!best || stat.mtimeMs > best.mtimeMs) {
      best = { convId, transcriptPath, mtimeMs: stat.mtimeMs };
    }
  }

  if (!best) return null;

  return {
    conversationId: best.convId,
    primaryWorkspace: null,
    workspacePaths: [],
    transcriptPath: best.transcriptPath,
    modelName: null,
    lastPromptPreview: '',
    updatedAt: new Date(best.mtimeMs).toISOString(),
    source: 'transcript-fallback',
  };
}

function sessionMatchesRepo(session, normRepo) {
  if (!normRepo || !session) return false;
  const candidates =
    Array.isArray(session.workspacePaths) && session.workspacePaths.length > 0
      ? session.workspacePaths
      : session.primaryWorkspace
        ? [session.primaryWorkspace]
        : [];
  const prefix = normRepo.endsWith('/') ? normRepo : `${normRepo}/`;
  return candidates.some((wp) => wp === normRepo || wp.startsWith(prefix));
}

export function resolveActiveSession({
  dataDir = resolveDataDir(),
  appDataDir = resolveAppDataDir(),
  conversationId = null,
  repoPath = null,
  mode = 'auto',
  now = Date.now,
  fsOps = { existsSync, readdirSync, statSync },
} = {}) {
  const registry = loadSessionRegistry({ dataDir, appDataDir });
  const rawConv = typeof conversationId === 'string' ? conversationId.trim() : '';

  // Priority 1: Explicit or pinned conversationId
  if (rawConv && isSafeId(rawConv)) {
    const matched = registry.sessions.find((s) => s.conversationId === rawConv);
    if (matched) {
      return { ...matched, source: 'explicit' };
    }
    return {
      conversationId: rawConv,
      primaryWorkspace: null,
      workspacePaths: [],
      transcriptPath: null,
      modelName: null,
      lastPromptPreview: '',
      updatedAt: null,
      source: 'explicit',
    };
  }

  if (mode === 'pinned') {
    return null;
  }

  let normRepo = null;
  if (typeof repoPath === 'string' && repoPath.trim()) {
    try {
      normRepo = canonicalPath(repoPath);
    } catch {
      normRepo = null;
    }
  }

  // Priority 2: Workspace-locked match
  if (mode === 'workspace') {
    if (!normRepo) return null;
    const matched = registry.sessions.find((s) => sessionMatchesRepo(s, normRepo));
    return matched ? { ...matched, source: 'workspace-match' } : null;
  }

  // Priority 3: Latest active hook session
  if (registry.sessions.length > 0) {
    const latest =
      (registry.latestConversationId &&
        registry.sessions.find((s) => s.conversationId === registry.latestConversationId)) ||
      registry.sessions[0];
    if (latest) {
      return { ...latest, source: 'hook-latest' };
    }
  }

  // Priority 4: Cold-start transcript fallback
  return findLatestTranscriptFallback({ appDataDir, now, fsOps });
}
