import { listIssueDriveLinks } from '../../../../src/issue-drive-links.mjs';
import { extractIssueNumberFromBranch } from '../../../../src/issue-links.mjs';
import {
  getBranchRulesCacheKey,
  resolveEffectiveBranchRules,
} from '../../../../src/workspace-presets.mjs';
import { readBodyJson, sendJson } from '../http.mjs';

const ISSUES_FRESH_TTL_MS = 30_000;
const ISSUES_STALE_TTL_MS = 300_000;
const ISSUE_DETAIL_FRESH_TTL_MS = 60_000;

export function registerIssuesRoutes(router, ctx) {
  const {
    dataDir,
    now,
    git,
    github,
    broadcastEvent,
    resolveRepoContext,
    issueGitLinksCache,
    issuesCache,
    issueDetailCache,
    invalidateIssuesCache,
    readIssuesDiskCache,
    fetchIssuesDeduplicated,
    triggerBackgroundIssuesRefresh,
    fetchIssueDetailDeduplicated,
  } = ctx;

  function loadDriveLinksMap(remoteSlug) {
    if (!remoteSlug) return {};
    try {
      const entries = listIssueDriveLinks({ repo: remoteSlug, dataDir });
      const map = {};
      for (const entry of entries) {
        map[String(entry.issueNumber)] = {
          fileId: entry.fileId,
          fileName: entry.fileName,
          completed: Boolean(entry.completed),
          completedAt: entry.completedAt ?? null,
          updatedAt: entry.updatedAt ?? null,
          driveUrl: `https://drive.google.com/open?id=${encodeURIComponent(entry.fileId)}`,
        };
      }
      return map;
    } catch {
      return {};
    }
  }

  // GitHub Issues API
  router.add('GET', '/api/issues/git-links', async ({ res, url }) => {
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 200, {
        available: false,
        branch: null,
        branchIssueNumber: null,
        tags: [],
        unreleasedCommitCount: 0,
        issues: {},
        commitsBySha: {},
        driveLinks: {},
      });
      return;
    }
    const force = url.searchParams.get('force') === '1';
    const branchRules = resolveEffectiveBranchRules(gitInfo.repoPath, { dataDir });
    const cacheKey = `${gitInfo.repoPath}::${gitInfo.headSha || ''}::${getBranchRulesCacheKey(branchRules)}`;
    const driveLinks = loadDriveLinksMap(gitInfo.remoteSlug);
    if (!force && issueGitLinksCache.has(cacheKey)) {
      sendJson(res, 200, { ...issueGitLinksCache.get(cacheKey), driveLinks, cached: true });
      return;
    }
    const index =
      typeof git.getIssueGitIndex === 'function'
        ? await git.getIssueGitIndex(gitInfo.repoPath, { branchRules })
        : { tags: [], unreleasedCommitCount: 0, issues: {}, commitsBySha: {} };
    const payload = {
      available: true,
      branch: gitInfo.branch ?? null,
      branchIssueNumber: extractIssueNumberFromBranch(gitInfo.branch, { branchRules }),
      branchRules,
      ...index,
    };
    if (issueGitLinksCache.size >= 10) {
      const oldestKey = issueGitLinksCache.keys().next().value;
      if (oldestKey !== undefined) issueGitLinksCache.delete(oldestKey);
    }
    issueGitLinksCache.set(cacheKey, payload);
    sendJson(res, 200, { ...payload, driveLinks, cached: false });
    return;
  });

  router.add('GET', '/api/issues', async ({ res, url }) => {
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.remoteSlug) {
      sendJson(res, 200, {
        available: false,
        reason: !gitInfo.isGitRepo ? 'not_git_repo' : 'no_github_remote',
        issues: [],
        labels: [],
      });
      return;
    }
    const state = url.searchParams.get('state') || 'open';
    const search = url.searchParams.get('search') || '';
    const trimmedSearch = search.trim();
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number(rawLimit) : 30;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(Math.trunc(parsedLimit), 200) : 30;
    const force = url.searchParams.get('force') === '1';
    const includeLabels = url.searchParams.get('includeLabels') === '1';
    const cacheKey =
      limit === 30
        ? `${gitInfo.remoteSlug}::${state}::${trimmedSearch}`
        : `${gitInfo.remoteSlug}::${state}::${trimmedSearch}::limit=${limit}`;
    let cached = !force ? issuesCache.get(cacheKey) : null;
    if (!force && !cached) {
      const diskEntry = readIssuesDiskCache(gitInfo.remoteSlug, cacheKey);
      if (diskEntry && now() - diskEntry.updatedAt < ISSUES_STALE_TTL_MS) {
        cached = {
          issues: diskEntry.issues,
          updatedAt: diskEntry.updatedAt,
          forceStale: true,
        };
        issuesCache.set(cacheKey, cached);
      }
    }
    const labelsPromise = includeLabels
      ? github.listLabels(gitInfo.repoPath, { repoSlug: gitInfo.remoteSlug }).catch(() => [])
      : Promise.resolve([]);

    if (!force && cached) {
      const age = now() - cached.updatedAt;
      if (!cached.forceStale && age < ISSUES_FRESH_TTL_MS) {
        const labels = await labelsPromise;
        sendJson(res, 200, {
          available: true,
          remoteSlug: gitInfo.remoteSlug,
          issues: cached.issues,
          labels,
          cached: true,
        });
        return;
      }
      if (age < ISSUES_STALE_TTL_MS) {
        triggerBackgroundIssuesRefresh({
          repoPath: gitInfo.repoPath,
          remoteSlug: gitInfo.remoteSlug,
          state,
          search: trimmedSearch,
          limit,
          cacheKey,
        });
        const labels = await labelsPromise;
        sendJson(res, 200, {
          available: true,
          remoteSlug: gitInfo.remoteSlug,
          issues: cached.issues,
          labels,
          cached: true,
          stale: true,
        });
        return;
      }
    }

    const [issues, labels] = await Promise.all([
      fetchIssuesDeduplicated({
        repoPath: gitInfo.repoPath,
        remoteSlug: gitInfo.remoteSlug,
        state,
        search: trimmedSearch,
        limit,
        cacheKey,
      }),
      labelsPromise,
    ]);
    sendJson(res, 200, {
      available: true,
      remoteSlug: gitInfo.remoteSlug,
      issues,
      labels,
      cached: false,
    });
    return;
  });

  router.add('GET', '/api/issues/detail', async ({ res, url }) => {
    const num = Number(url.searchParams.get('number'));
    if (!Number.isInteger(num) || num <= 0) {
      sendJson(res, 400, { error: 'Invalid issue number' });
      return;
    }
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeStatus: false,
      includeMerge: false,
    });
    const force = url.searchParams.get('force') === '1';
    const scopeKey = gitInfo.remoteSlug || gitInfo.repoPath || '';
    const cacheKey = `${scopeKey}::${num}`;
    const cached = !force ? issueDetailCache.get(cacheKey) : null;
    if (cached && now() - cached.updatedAt < ISSUE_DETAIL_FRESH_TTL_MS) {
      sendJson(res, 200, { issue: cached.issue, cached: true });
      return;
    }
    const issue = await fetchIssueDetailDeduplicated({
      repoPath: gitInfo.repoPath,
      remoteSlug: gitInfo.remoteSlug,
      num,
      cacheKey,
      scopeKey,
    });
    sendJson(res, 200, { issue, cached: false });
    return;
  });

  /**
   * Shared shape of every issue change: check the issue number (unless creating), find the
   * repo, run the gh call, drop cached lists and tell open panels which issue changed.
   */
  function issueMutation({ needsNumber = true, status = 200, run }) {
    return async ({ req, res }) => {
      const body = await readBodyJson(req);
      const num = Number(body.number);
      if (needsNumber && (!Number.isInteger(num) || num <= 0)) {
        sendJson(res, 400, { error: 'Invalid issue number' });
        return;
      }
      const { git: gitInfo } = await resolveRepoContext(body.repoPath, {
        includeStatus: false,
        includeMerge: false,
      });
      const repoSlug = gitInfo.remoteSlug;
      const { result, issueNumber } = await run({ gitInfo, repoSlug, num, body });
      invalidateIssuesCache(repoSlug);
      broadcastEvent('issues-invalidated', {
        repoPath: gitInfo.repoPath,
        remoteSlug: repoSlug,
        issueNumber: needsNumber ? num : (issueNumber ?? null),
      });
      sendJson(res, status, result);
    };
  }

  router.add(
    'POST',
    '/api/issues',
    issueMutation({
      needsNumber: false,
      status: 201,
      run: async ({ gitInfo, repoSlug, body }) => {
        const cleanTitle = typeof body.title === 'string' ? body.title.trim() : '';
        if (!cleanTitle) {
          const err = new Error('Issue title is required');
          err.status = 400;
          throw err;
        }
        const issue = await github.createIssue(gitInfo.repoPath, {
          title: cleanTitle,
          body: body.body || '',
          labels: body.labels || [],
          repoSlug,
        });
        return { result: { issue }, issueNumber: issue?.number };
      },
    }),
  );

  router.add(
    'PATCH',
    '/api/issues',
    issueMutation({
      run: async ({ gitInfo, repoSlug, num, body }) => {
        const issue = await github.editIssue(gitInfo.repoPath, num, {
          title: body.title,
          body: body.body,
          addLabels: body.addLabels || [],
          removeLabels: body.removeLabels || [],
          repoSlug,
        });
        return { result: { issue } };
      },
    }),
  );

  router.add(
    'POST',
    '/api/issues/close',
    issueMutation({
      run: async ({ gitInfo, repoSlug, num, body }) => {
        const issue = await github.closeIssue(gitInfo.repoPath, num, {
          reason: body.reason || 'completed',
          comment: body.comment || '',
          repoSlug,
        });
        return { result: { issue } };
      },
    }),
  );

  router.add(
    'POST',
    '/api/issues/reopen',
    issueMutation({
      run: async ({ gitInfo, repoSlug, num, body }) => {
        const issue = await github.reopenIssue(gitInfo.repoPath, num, {
          comment: body.comment || '',
          repoSlug,
        });
        return { result: { issue } };
      },
    }),
  );

  router.add(
    'POST',
    '/api/issues/comment',
    issueMutation({
      run: async ({ gitInfo, repoSlug, num, body }) => ({
        result: await github.commentIssue(gitInfo.repoPath, num, body.body, { repoSlug }),
      }),
    }),
  );
}
