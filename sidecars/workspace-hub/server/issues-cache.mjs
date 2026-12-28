import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../../../src/json-file.mjs';
import { hashCacheKey } from './http.mjs';

/**
 * GitHub issue list/detail caches: in memory, on disk, de-duplicated in flight, with a
 * generation counter so a response that started before an invalidation is never cached.
 */
export function createIssuesCache({ dataDir, github, now, broadcastEvent }) {
  const issuesCacheDir = join(dataDir, 'cache', 'issues');
  const issuesCache = new Map();
  const issuesInFlight = new Map();
  const issueDetailCache = new Map();
  const issueDetailInFlight = new Map();
  const issuesGeneration = new Map();
  const issueCaches = [issuesCache, issuesInFlight, issueDetailCache, issueDetailInFlight];
  let globalIssuesGen = 0;

  function getIssuesGeneration(remoteSlug) {
    return globalIssuesGen + (issuesGeneration.get(remoteSlug) || 0);
  }

  function getIssuesDiskCachePath(remoteSlug, cacheKey) {
    const slugHash = hashCacheKey(remoteSlug).slice(0, 16);
    const keyHash = hashCacheKey(cacheKey).slice(0, 24);
    return join(issuesCacheDir, `${slugHash}-${keyHash}.json`);
  }

  function readIssuesDiskCache(remoteSlug, cacheKey) {
    try {
      const entry = readJsonSafe(getIssuesDiskCachePath(remoteSlug, cacheKey), null);
      if (
        !entry ||
        typeof entry !== 'object' ||
        entry.cacheKey !== cacheKey ||
        !Array.isArray(entry.issues) ||
        typeof entry.updatedAt !== 'number' ||
        !Number.isFinite(entry.updatedAt)
      ) {
        return null;
      }
      return entry;
    } catch {
      return null;
    }
  }

  function writeIssuesDiskCache(remoteSlug, cacheKey, payload) {
    try {
      writeJsonAtomic(getIssuesDiskCachePath(remoteSlug, cacheKey), payload);
    } catch {
      // Ignore disk cache write failures; memory cache still serves callers.
    }
  }

  function clearIssuesDiskCache(remoteSlug) {
    try {
      if (!existsSync(issuesCacheDir)) return;
      if (!remoteSlug) {
        for (const entry of readdirSync(issuesCacheDir)) {
          rmSync(join(issuesCacheDir, entry), { recursive: true, force: true });
        }
        return;
      }
      const slugPrefix = `${hashCacheKey(remoteSlug).slice(0, 16)}-`;
      for (const entry of readdirSync(issuesCacheDir)) {
        if (entry.startsWith(slugPrefix)) {
          rmSync(join(issuesCacheDir, entry), { force: true });
        }
      }
    } catch {
      // Ignore disk cache cleanup failures.
    }
  }

  function invalidateIssuesCache(remoteSlug) {
    if (!remoteSlug) {
      globalIssuesGen += 1;
      for (const cache of issueCaches) {
        cache.clear();
      }
      clearIssuesDiskCache(null);
      return;
    }
    issuesGeneration.set(remoteSlug, (issuesGeneration.get(remoteSlug) || 0) + 1);
    const prefix = `${remoteSlug}::`;
    for (const cache of issueCaches) {
      for (const key of cache.keys()) {
        if (key.startsWith(prefix)) {
          cache.delete(key);
        }
      }
    }
    clearIssuesDiskCache(remoteSlug);
  }

  function fetchIssuesDeduplicated({ repoPath, remoteSlug, state, search, limit = 30, cacheKey }) {
    const existing = issuesInFlight.get(cacheKey);
    if (existing) return existing;

    const genAtStart = getIssuesGeneration(remoteSlug);
    const promise = github
      .listIssues(repoPath, {
        state,
        search,
        limit,
        repoSlug: remoteSlug,
      })
      .then((issues) => {
        if (getIssuesGeneration(remoteSlug) === genAtStart) {
          const updatedAt = now();
          issuesCache.set(cacheKey, { issues, updatedAt });
          writeIssuesDiskCache(remoteSlug, cacheKey, { cacheKey, issues, updatedAt });
        }
        return issues;
      })
      .finally(() => {
        if (issuesInFlight.get(cacheKey) === promise) {
          issuesInFlight.delete(cacheKey);
        }
      });

    issuesInFlight.set(cacheKey, promise);
    return promise;
  }

  function triggerBackgroundIssuesRefresh({
    repoPath,
    remoteSlug,
    state,
    search,
    limit = 30,
    cacheKey,
  }) {
    if (issuesInFlight.has(cacheKey)) return;
    const genAtStart = getIssuesGeneration(remoteSlug);
    fetchIssuesDeduplicated({
      repoPath,
      remoteSlug,
      state,
      search,
      limit,
      cacheKey,
    })
      .then((freshIssues) => {
        if (getIssuesGeneration(remoteSlug) === genAtStart) {
          broadcastEvent('issues', {
            repoPath,
            remoteSlug,
            state,
            search,
            issues: freshIssues,
          });
        }
      })
      .catch(() => {
        // Stale response already served; ignore background revalidation errors.
      });
  }

  function fetchIssueDetailDeduplicated({ repoPath, remoteSlug, num, cacheKey, scopeKey }) {
    const existing = issueDetailInFlight.get(cacheKey);
    if (existing) return existing;

    const genAtStart = getIssuesGeneration(scopeKey);
    const promise = github
      .getIssue(repoPath, num, {
        repoSlug: remoteSlug,
      })
      .then((issue) => {
        if (issue && getIssuesGeneration(scopeKey) === genAtStart) {
          issueDetailCache.set(cacheKey, { issue, updatedAt: now() });
        }
        return issue;
      })
      .finally(() => {
        if (issueDetailInFlight.get(cacheKey) === promise) {
          issueDetailInFlight.delete(cacheKey);
        }
      });

    issueDetailInFlight.set(cacheKey, promise);
    return promise;
  }

  return {
    issuesCache,
    issueDetailCache,
    invalidateIssuesCache,
    readIssuesDiskCache,
    fetchIssuesDeduplicated,
    triggerBackgroundIssuesRefresh,
    fetchIssueDetailDeduplicated,
  };
}
