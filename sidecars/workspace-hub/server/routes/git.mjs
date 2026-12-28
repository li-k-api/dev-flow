import { sendJson } from '../http.mjs';
import { normalizeRelPath } from '../workspace-files.mjs';

export function registerGitRoutes(router, ctx) {
  const { git, resolveRepoContext, resolveWorkspaceRoot } = ctx;

  // Git Graph API
  // Files the current branch changes since it left its base branch, committed or not.
  router.add('GET', '/api/git/branch-changes', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });
    if (typeof git.getBranchChanges !== 'function') {
      sendJson(res, 200, { files: [], bases: [] });
      return;
    }
    const repos = gitInfo.isGitRepo
      ? [{ repoPath: rootReal, subRel: '' }]
      : gitInfo.isMultiRepo && Array.isArray(gitInfo.subRepos)
        ? gitInfo.subRepos.map((sub) => ({
            repoPath: sub.repoPath,
            subRel: normalizeRelPath(sub.relPath),
          }))
        : [];
    const results = await Promise.all(
      repos.map(async ({ repoPath, subRel }) => {
        const result = await git.getBranchChanges(repoPath).catch(() => null);
        return { subRel, result };
      }),
    );
    const files = [];
    const bases = [];
    for (const { subRel, result } of results) {
      if (!result) continue;
      bases.push({
        subRepo: subRel || null,
        baseRef: result.baseRef,
        mergeBase: result.mergeBase,
        branch: result.branch,
        commitCount: result.commitCount,
        ...(result.error ? { error: result.error } : {}),
      });
      for (const f of result.files || []) {
        const filePath = normalizeRelPath(f.path);
        const oldPath = f.oldPath ? normalizeRelPath(f.oldPath) : '';
        files.push({
          ...f,
          path: subRel ? `${subRel}/${filePath}` : filePath,
          oldPath: oldPath ? (subRel ? `${subRel}/${oldPath}` : oldPath) : null,
          diffBase: result.mergeBase,
          ...(subRel ? { subRepo: subRel } : {}),
        });
      }
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    sendJson(res, 200, { files, bases });
    return;
  });

  router.add('GET', '/api/git/graph', async ({ res, url }) => {
    const tag = url.searchParams.get('tag')?.trim() || '';
    const prevTag = url.searchParams.get('prevTag')?.trim() || '';
    const fromTag = url.searchParams.get('fromTag')?.trim() || '';
    const branch = url.searchParams.get('branch')?.trim() || '';
    const SAFE_REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/@+#-]{1,128}$/;
    if (tag && !SAFE_REF_RE.test(tag)) {
      sendJson(res, 400, { error: 'Invalid tag' });
      return;
    }
    if (prevTag && !SAFE_REF_RE.test(prevTag)) {
      sendJson(res, 400, { error: 'Invalid prevTag' });
      return;
    }
    if (fromTag && !SAFE_REF_RE.test(fromTag)) {
      sendJson(res, 400, { error: 'Invalid fromTag' });
      return;
    }
    if (branch && !SAFE_REF_RE.test(branch)) {
      sendJson(res, 400, { error: 'Invalid branch' });
      return;
    }

    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'));
    if (!gitInfo.isGitRepo) {
      sendJson(res, 200, {
        available: false,
        reason: 'not_git_repo',
        commits: [],
        hasMore: false,
      });
      return;
    }
    const scope = url.searchParams.get('scope') === 'head' ? 'head' : 'all';
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number(rawLimit) : 30;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(Math.trunc(parsedLimit), 500) : 30;
    const graphOpts = { limit, scope };
    if (tag) graphOpts.tag = tag;
    if (prevTag) graphOpts.prevTag = prevTag;
    if (fromTag) graphOpts.fromTag = fromTag;
    if (branch) graphOpts.branch = branch;
    const graph =
      typeof git.getGitGraph === 'function'
        ? await git.getGitGraph(gitInfo.repoPath, graphOpts)
        : { commits: [], hasMore: false };
    sendJson(res, 200, {
      available: true,
      branch: gitInfo.branch,
      headSha: gitInfo.headSha,
      dirtyCount: gitInfo.dirtyCount,
      ...graph,
    });
    return;
  });

  router.add('GET', '/api/git/commit', async ({ res, url }) => {
    const sha = url.searchParams.get('sha') || '';
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) {
      sendJson(res, 400, { error: 'Invalid commit SHA' });
      return;
    }
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 400, { error: 'Not a git repository' });
      return;
    }
    const commit =
      typeof git.getCommitDetail === 'function'
        ? await git.getCommitDetail(gitInfo.repoPath, sha)
        : null;
    sendJson(res, 200, { commit });
    return;
  });
}
