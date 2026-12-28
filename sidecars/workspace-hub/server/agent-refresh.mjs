import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  canonicalPath,
  isAntigravityConversationPath,
  isPathInsideDir,
  resolveAppDataDir,
} from '../../../src/paths.mjs';

// Agent events: the agent changed Git, file, or GitHub state from its own tools
// (`gh issue close`, `git commit`, `write_file`, a GitHub MCP tool...). Hooks leave event files;
// batch them briefly so a burst of commands becomes one refresh per repo.
export function createAgentRefresh({
  resolveRepoContext,
  invalidateIssuesCache,
  issueGitLinksCache,
  broadcastEvent,
  broadcastGitChanged,
  agentEventDebounceMs,
  appDataDir = resolveAppDataDir(),
}) {
  const pendingAgentRefresh = new Map();
  let agentRefreshTimer = null;

  function resolveExistingDir(rawPath, workspaceRoots, { allowParentFallback = false } = {}) {
    if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.startsWith('~')) return null;
    let abs;
    try {
      abs = canonicalPath(rawPath);
    } catch {
      abs = resolve(rawPath);
    }
    if (existsSync(abs)) {
      try {
        const st = statSync(abs);
        if (st.isDirectory()) return abs;
        if (st.isFile()) return canonicalPath(dirname(abs));
      } catch {
        return null;
      }
      return null;
    }

    const insideWorkspace = workspaceRoots.some((ws) => isPathInsideDir(abs, ws));
    if (insideWorkspace) {
      let curr = dirname(abs);
      while (workspaceRoots.some((ws) => isPathInsideDir(curr, ws))) {
        if (existsSync(curr)) {
          try {
            if (statSync(curr).isDirectory()) return canonicalPath(curr);
          } catch {
            return null;
          }
        }
        const parent = dirname(curr);
        if (parent === curr) break;
        curr = parent;
      }
    }

    if (allowParentFallback) {
      const parent = dirname(abs);
      if (parent !== abs && existsSync(parent)) {
        try {
          if (statSync(parent).isDirectory()) return canonicalPath(parent);
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  async function resolveAgentEventTarget(rawPath, workspaceRoots, opts) {
    const dirCandidate = resolveExistingDir(rawPath, workspaceRoots, opts);
    if (!dirCandidate || isAntigravityConversationPath(dirCandidate, { appDataDir })) return null;
    try {
      const { git: gitInfo } = await resolveRepoContext(dirCandidate, {
        includeStatus: false,
        includeMerge: false,
      });
      if (gitInfo.isGitRepo && gitInfo.repoPath) {
        return {
          repoPath: gitInfo.repoPath,
          remoteSlug: gitInfo.remoteSlug || null,
        };
      }
      const enclosingWs = workspaceRoots.find((ws) => isPathInsideDir(dirCandidate, ws));
      return {
        repoPath: enclosingWs ?? dirCandidate,
        remoteSlug: gitInfo.remoteSlug || null,
      };
    } catch {
      return null;
    }
  }

  async function flushAgentRefresh() {
    agentRefreshTimer = null;
    const batch = [...pendingAgentRefresh.values()];
    pendingAgentRefresh.clear();
    for (const item of batch) {
      if (item.kinds.has('issues')) {
        const slug = item.repoSlug || item.remoteSlug || null;
        invalidateIssuesCache(slug);
        issueGitLinksCache.clear();
        const issueNumber = item.issueNumbers.size === 1 ? [...item.issueNumbers][0] || null : null;
        const payload = { remoteSlug: slug, issueNumber, source: 'agent' };
        // An explicit `--repo` may name another repo than the folder: route by slug only.
        if (item.repoPath && (!item.repoSlug || item.repoSlug === item.remoteSlug)) {
          payload.repoPath = item.repoPath;
        }
        broadcastEvent('issues-invalidated', payload);
      }
      if (item.kinds.has('git') && item.repoPath) {
        try {
          await broadcastGitChanged({
            repoPath: item.repoPath,
            refsChanged: item.refsChanged,
            workingTreeChanged: item.workingTreeChanged || !item.refsChanged,
          });
        } catch {
          // The .git watcher still covers local changes
        }
      }
    }
  }

  async function handleAgentEvent(event) {
    const kinds = Array.isArray(event?.kinds)
      ? event.kinds.filter((k) => k === 'git' || k === 'issues')
      : [];
    if (kinds.length === 0) return;
    const repoSlug =
      typeof event.repoSlug === 'string' && /^[^/\s]+\/[^/\s]+$/.test(event.repoSlug)
        ? event.repoSlug
        : null;
    const issueNumber =
      Number.isInteger(event.issueNumber) && event.issueNumber > 0 ? event.issueNumber : null;

    const workspaceRoots = [];
    if (Array.isArray(event.workspacePaths)) {
      for (const rawWs of event.workspacePaths) {
        if (typeof rawWs !== 'string' || !rawWs.trim() || rawWs.startsWith('~')) continue;
        try {
          const wsDir = canonicalPath(rawWs);
          if (
            existsSync(wsDir) &&
            statSync(wsDir).isDirectory() &&
            !isAntigravityConversationPath(wsDir, { appDataDir }) &&
            !workspaceRoots.includes(wsDir)
          ) {
            workspaceRoots.push(wsDir);
          }
        } catch {
          // Ignore invalid workspace root
        }
      }
    }

    const candidates = [];
    if (Array.isArray(event.targetPaths) && event.targetPaths.length > 0) {
      for (const p of event.targetPaths) {
        if (typeof p === 'string') candidates.push({ path: p, isFileTarget: true });
      }
    } else if (typeof event.cwd === 'string') {
      candidates.push({ path: event.cwd, isFileTarget: false });
    } else if (Array.isArray(event.workspacePaths)) {
      for (const p of event.workspacePaths) {
        if (typeof p === 'string') candidates.push({ path: p, isFileTarget: false });
      }
    }

    const targets = [];
    const seenTargetKeys = new Set();
    for (const candidate of candidates.slice(0, 10)) {
      const target = await resolveAgentEventTarget(candidate.path, workspaceRoots, {
        allowParentFallback: candidate.isFileTarget,
      });
      if (!target) continue;
      const tKey = `${target.repoPath ?? ''}::${target.remoteSlug ?? ''}`;
      if (!seenTargetKeys.has(tKey)) {
        seenTargetKeys.add(tKey);
        targets.push(target);
      }
    }
    if (targets.length === 0) targets.push({ repoPath: null, remoteSlug: null });

    const eventRefsChanged = typeof event.refsChanged === 'boolean' ? event.refsChanged : true;
    const eventWorkingTreeChanged =
      typeof event.workingTreeChanged === 'boolean' ? event.workingTreeChanged : true;

    for (const target of targets) {
      const key = `${target.repoPath ?? ''}::${repoSlug ?? ''}`;
      let item = pendingAgentRefresh.get(key);
      if (!item) {
        item = {
          ...target,
          repoSlug,
          kinds: new Set(),
          issueNumbers: new Set(),
          refsChanged: false,
          workingTreeChanged: false,
        };
        pendingAgentRefresh.set(key, item);
      }
      for (const k of kinds) item.kinds.add(k);
      if (kinds.includes('git')) {
        item.refsChanged = item.refsChanged || eventRefsChanged;
        item.workingTreeChanged = item.workingTreeChanged || eventWorkingTreeChanged;
      }
      if (kinds.includes('issues')) {
        // A turn-end refresh (no number) means "anything may have changed".
        item.issueNumbers.add(issueNumber ?? 0);
        if (item.issueNumbers.has(0)) item.issueNumbers = new Set([0]);
      }
    }
    if (agentRefreshTimer) clearTimeout(agentRefreshTimer);
    agentRefreshTimer = setTimeout(() => {
      void flushAgentRefresh();
    }, agentEventDebounceMs);
    agentRefreshTimer.unref?.();
  }

  function close() {
    if (agentRefreshTimer) clearTimeout(agentRefreshTimer);
    agentRefreshTimer = null;
  }

  return { handleAgentEvent, close };
}
