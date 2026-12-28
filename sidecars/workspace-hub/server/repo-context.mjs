import { existsSync } from 'node:fs';
import { getActiveRepoContext } from '../../../src/active-context.mjs';
import {
  canonicalPath,
  isAntigravityConversationPath,
  resolveAppDataDir,
} from '../../../src/paths.mjs';
import { normalizeRelPath } from './workspace-files.mjs';

const GIT_CONTEXT_TTL_MS = 2_000;

/** Git facts about a folder, cached briefly (git is asked on nearly every request). */
export function createRepoContext({
  git,
  dataDir,
  appDataDir = resolveAppDataDir(),
  now,
  onInvalidate,
}) {
  const gitContextCache = new Map();
  let gitContextGen = 0;

  function invalidateGitContextCache({ refsChanged = true } = {}) {
    gitContextGen += 1;
    gitContextCache.clear();
    if (refsChanged !== false) {
      onInvalidate?.();
    }
  }

  async function resolveRepoContext(rawPath, { includeStatus = true, includeMerge = true } = {}) {
    const hasRawPath = typeof rawPath === 'string' && rawPath.trim().length > 0;
    let candidate = hasRawPath ? canonicalPath(rawPath) : null;
    if (!candidate) {
      const ctx = getActiveRepoContext({ dataDir });
      if (ctx?.repoPath) {
        const activeCandidate = canonicalPath(ctx.repoPath);
        if (!isAntigravityConversationPath(activeCandidate, { appDataDir })) {
          candidate = activeCandidate;
        }
      }
    }
    if (!candidate) {
      return { git: { isGitRepo: false, repoPath: null } };
    }
    let gitInfo = null;
    if (hasRawPath) {
      const cached = gitContextCache.get(candidate);
      if (
        cached &&
        now() < cached.expiresAt &&
        (!includeStatus || cached.includeStatus !== false) &&
        (!includeMerge || cached.includeMerge !== false)
      ) {
        gitInfo = cached.gitInfo;
      }
    }
    if (!gitInfo) {
      const genAtStart = gitContextGen;
      gitInfo = await git.resolveGitRepo(candidate, { includeStatus, includeMerge });
      if (
        !gitInfo.isGitRepo &&
        typeof git.discoverSubRepos === 'function' &&
        existsSync(candidate)
      ) {
        const subRepos = await git.discoverSubRepos(candidate, {
          includeStatus,
          includeMerge: false,
        });
        if (subRepos.length > 0) {
          gitInfo = {
            ...gitInfo,
            isMultiRepo: true,
            subRepos,
            dirtyCount: subRepos.reduce((sum, r) => sum + (r.dirtyCount || 0), 0),
          };
        }
      }
      if (hasRawPath && gitContextGen === genAtStart) {
        gitContextCache.set(candidate, {
          gitInfo,
          expiresAt: now() + GIT_CONTEXT_TTL_MS,
          includeStatus,
          includeMerge,
        });
      }
    }
    return { git: gitInfo };
  }

  async function getWorkspaceWorkingTreeStatus(rootReal, gitInfo) {
    if (typeof git.getWorkingTreeStatus !== 'function') {
      return { files: [] };
    }
    if (gitInfo.isGitRepo) {
      return git.getWorkingTreeStatus(rootReal);
    }
    if (gitInfo.isMultiRepo && Array.isArray(gitInfo.subRepos) && gitInfo.subRepos.length > 0) {
      const perRepo = await Promise.all(
        gitInfo.subRepos.map(async (sub) => {
          const res = await git.getWorkingTreeStatus(sub.repoPath).catch(() => ({ files: [] }));
          const subRel = normalizeRelPath(sub.relPath);
          return (res.files || []).map((f) => {
            const normFile = normalizeRelPath(f.path);
            const normOld = f.oldPath ? normalizeRelPath(f.oldPath) : '';
            return {
              ...f,
              path: subRel ? `${subRel}/${normFile}` : normFile,
              oldPath: normOld ? (subRel ? `${subRel}/${normOld}` : normOld) : null,
              subRepo: subRel,
            };
          });
        }),
      );
      return { files: perRepo.flat() };
    }
    return { files: [] };
  }

  return { resolveRepoContext, invalidateGitContextCache, getWorkspaceWorkingTreeStatus };
}
