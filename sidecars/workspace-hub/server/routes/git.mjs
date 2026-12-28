import { readBodyJson, sendJson } from '../http.mjs';
import { normalizeRelPath } from '../workspace-files.mjs';

const STASH_REF_RE = /^stash@\{\d+\}$/;

export function registerGitRoutes(router, ctx) {
  const { git, resolveRepoContext, resolveWorkspaceRoot, invalidateGitContextCache, syncState } =
    ctx;

  function bumpAfterStashMutation(repoPath) {
    invalidateGitContextCache?.({ refsChanged: true });
    syncState?.bumpGit(repoPath, { refsChanged: true, workingTreeChanged: true });
  }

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

  // Bounded diff bundle for AI commit draft / code review prompts.
  router.add('GET', '/api/git/diff-bundle', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const rawSubRepo = url.searchParams.get('subRepo')?.trim() || '';
    const subRepoFilter = rawSubRepo ? normalizeRelPath(rawSubRepo) : '';
    const rawMode = url.searchParams.get('mode')?.trim() || 'auto';
    const mode =
      rawMode === 'staged' || rawMode === 'working' || rawMode === 'branch' || rawMode === 'auto'
        ? rawMode
        : 'auto';
    const excludeTests = url.searchParams.get('excludeTests') === '1';
    const rawMaxBytes = url.searchParams.get('maxBytes');
    const parsedMaxBytes = rawMaxBytes ? Number(rawMaxBytes) : 32000;
    const maxTotalBytes = Number.isFinite(parsedMaxBytes)
      ? Math.max(4000, Math.min(Math.trunc(parsedMaxBytes), 64000))
      : 32000;

    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });

    let targetRepoPath = null;
    if (gitInfo.isGitRepo && gitInfo.repoPath) {
      targetRepoPath = gitInfo.repoPath;
    } else if (
      gitInfo.isMultiRepo &&
      Array.isArray(gitInfo.subRepos) &&
      gitInfo.subRepos.length > 0
    ) {
      if (subRepoFilter) {
        const matched = gitInfo.subRepos.find(
          (sr) => normalizeRelPath(sr.relPath) === subRepoFilter,
        );
        if (!matched) {
          sendJson(res, 400, { error: 'Invalid subRepo' });
          return;
        }
        targetRepoPath = matched.repoPath;
      } else {
        const dirtySubs = [];
        for (const sr of gitInfo.subRepos) {
          let isDirty = (sr.dirtyCount ?? 0) > 0;
          if (typeof git.getWorkingTreeStatus === 'function') {
            const st = await git.getWorkingTreeStatus(sr.repoPath).catch(() => null);
            if (st?.files) isDirty = st.files.length > 0;
          }
          if (isDirty) dirtySubs.push(sr);
        }
        if (dirtySubs.length === 1) {
          targetRepoPath = dirtySubs[0].repoPath;
        } else if (dirtySubs.length > 1) {
          sendJson(res, 400, {
            error:
              '변경된 하위 저장소가 여러 개입니다. 상단에서 하위 저장소 필터를 먼저 선택해 주세요.',
          });
          return;
        } else {
          targetRepoPath = gitInfo.subRepos[0].repoPath;
        }
      }
    } else {
      sendJson(res, 400, { error: 'Not a git repository' });
      return;
    }

    if (typeof git.getDiffBundle !== 'function') {
      sendJson(res, 200, {
        repoPath: targetRepoPath,
        branch: gitInfo.branch ?? null,
        branchIssueNumber: null,
        mode,
        resolvedMode: mode === 'auto' ? 'working' : mode,
        baseRef: null,
        counts: { total: 0, staged: 0, unstaged: 0, untracked: 0 },
        files: [],
        diffText: '',
        includedDiffCount: 0,
        omittedDiffFiles: [],
        truncated: false,
        totalAdditions: 0,
        totalDeletions: 0,
      });
      return;
    }

    const bundle = await git.getDiffBundle(targetRepoPath, {
      mode,
      excludeTests,
      maxTotalBytes,
    });
    sendJson(res, 200, bundle);
  });

  // Git Stash management routes
  router.add('GET', '/api/git/stashes', async ({ res, url }) => {
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 200, {
        available: false,
        repoPath: gitInfo.repoPath ?? null,
        branch: null,
        dirtyCount: 0,
        stashes: [],
      });
      return;
    }
    const stashes =
      typeof git.listStashes === 'function' ? await git.listStashes(gitInfo.repoPath) : [];
    sendJson(res, 200, {
      available: true,
      repoPath: gitInfo.repoPath,
      branch: gitInfo.branch ?? null,
      dirtyCount: gitInfo.dirtyCount ?? 0,
      stashes,
    });
  });

  router.add('GET', '/api/git/stash-detail', async ({ res, url }) => {
    const ref = url.searchParams.get('ref')?.trim() || '';
    if (!STASH_REF_RE.test(ref)) {
      sendJson(res, 400, { error: 'Invalid stash ref' });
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
    const detail =
      typeof git.getStashDetail === 'function'
        ? await git.getStashDetail(gitInfo.repoPath, ref)
        : { ref, files: [] };
    sendJson(res, 200, detail);
  });

  router.add('POST', '/api/git/stashes', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const { git: gitInfo } = await resolveRepoContext(body.repoPath, {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 400, { error: 'Not a git repository' });
      return;
    }
    const createRes =
      typeof git.createStash === 'function'
        ? await git.createStash(gitInfo.repoPath, {
            message: typeof body.message === 'string' ? body.message : '',
            includeUntracked: body.includeUntracked !== false,
          })
        : { created: false };
    bumpAfterStashMutation(gitInfo.repoPath);
    const stashes =
      typeof git.listStashes === 'function' ? await git.listStashes(gitInfo.repoPath) : [];
    sendJson(res, 200, { ok: true, ...createRes, stashes });
  });

  router.add('POST', '/api/git/stashes/apply', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
    if (!STASH_REF_RE.test(ref)) {
      sendJson(res, 400, { error: 'Invalid stash ref' });
      return;
    }
    const { git: gitInfo } = await resolveRepoContext(body.repoPath, {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 400, { error: 'Not a git repository' });
      return;
    }
    const applyRes =
      typeof git.applyStash === 'function'
        ? await git.applyStash(gitInfo.repoPath, ref, { pop: Boolean(body.pop) })
        : { ok: true, conflict: false, dropped: false, conflictFiles: [] };
    bumpAfterStashMutation(gitInfo.repoPath);
    const stashes =
      typeof git.listStashes === 'function' ? await git.listStashes(gitInfo.repoPath) : [];
    sendJson(res, 200, { ...applyRes, stashes });
  });

  router.add('DELETE', '/api/git/stashes', async ({ req, res, url }) => {
    let body = {};
    try {
      body = await readBodyJson(req);
    } catch {
      body = {};
    }
    const ref =
      (typeof body?.ref === 'string' && body.ref.trim()) ||
      url.searchParams.get('ref')?.trim() ||
      '';
    if (!STASH_REF_RE.test(ref)) {
      sendJson(res, 400, { error: 'Invalid stash ref' });
      return;
    }
    const rawRepoPath =
      (typeof body?.repoPath === 'string' && body.repoPath.trim()) ||
      url.searchParams.get('repoPath')?.trim() ||
      '';
    const { git: gitInfo } = await resolveRepoContext(rawRepoPath || null, {
      includeStatus: false,
      includeMerge: false,
    });
    if (!gitInfo.isGitRepo || !gitInfo.repoPath) {
      sendJson(res, 400, { error: 'Not a git repository' });
      return;
    }
    if (typeof git.dropStash === 'function') {
      await git.dropStash(gitInfo.repoPath, ref);
    }
    bumpAfterStashMutation(gitInfo.repoPath);
    const stashes =
      typeof git.listStashes === 'function' ? await git.listStashes(gitInfo.repoPath) : [];
    sendJson(res, 200, { ok: true, stashes });
  });
}
