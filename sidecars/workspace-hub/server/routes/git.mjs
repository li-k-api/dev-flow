import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { findOwningSubRepo } from '../../../../src/git.mjs';
import { resolveEffectiveBranchRules } from '../../../../src/workspace-presets.mjs';
import { readBodyJson, sendJson } from '../http.mjs';
import { isInsideGitDir, normalizeRelPath, resolveWorkspaceFile } from '../workspace-files.mjs';

const STASH_REF_RE = /^stash@\{\d+\}$/;
const MAX_BLAME_FILE_BYTES = 1024 * 1024;
const MAX_FULL_BLAME_LINES = 5000;
const BLAME_WINDOW_LINES = 400;
const MAX_BLAME_RANGE_SPAN = 1000;
const MAX_BLAME_CACHE_ENTRIES = 20;

function looksBinaryBuffer(buf) {
  const scanLen = Math.min(buf.length, 8192);
  for (let i = 0; i < scanLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function registerGitRoutes(router, ctx) {
  const {
    dataDir,
    git,
    resolveRepoContext,
    resolveWorkspaceRoot,
    invalidateGitContextCache,
    syncState,
    fileBlameCache,
  } = ctx;

  function bumpAfterStashMutation(repoPath) {
    invalidateGitContextCache?.({ refsChanged: true });
    syncState?.bumpGit(repoPath, { refsChanged: true, workingTreeChanged: true });
  }

  // Branch list for preset branch-rule autocomplete suggestions.
  router.add('GET', '/api/git/branches', async ({ res, url }) => {
    const { git: gitInfo } = await resolveRepoContext(url.searchParams.get('repoPath'), {
      includeStatus: false,
      includeMerge: false,
    });
    if (typeof git.listBranches !== 'function') {
      sendJson(res, 200, { available: false, branches: [], local: [], remote: [] });
      return;
    }
    const targetRepos =
      gitInfo.isGitRepo && gitInfo.repoPath
        ? [gitInfo.repoPath]
        : gitInfo.isMultiRepo && Array.isArray(gitInfo.subRepos)
          ? gitInfo.subRepos.map((sr) => sr.repoPath).filter(Boolean)
          : [];
    if (targetRepos.length === 0) {
      sendJson(res, 200, { available: false, branches: [], local: [], remote: [] });
      return;
    }
    const lists = await Promise.all(
      targetRepos.map((rp) =>
        git.listBranches(rp).catch(() => ({ local: [], remote: [], all: [] })),
      ),
    );
    const localSet = new Set();
    const remoteSet = new Set();
    const allSet = new Set();
    for (const list of lists) {
      for (const b of list?.local || []) localSet.add(b);
      for (const b of list?.remote || []) remoteSet.add(b);
      for (const b of list?.all || []) allSet.add(b);
    }
    sendJson(res, 200, {
      available: true,
      branches: Array.from(allSet),
      local: Array.from(localSet),
      remote: Array.from(remoteSet),
    });
    return;
  });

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
        const branchRules = resolveEffectiveBranchRules(repoPath, { dataDir });
        const result = await git.getBranchChanges(repoPath, { branchRules }).catch(() => null);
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
        ...(result.baseRefSource ? { baseRefSource: result.baseRefSource } : {}),
        ...(typeof result.presetFallback === 'boolean'
          ? { presetFallback: result.presetFallback }
          : {}),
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
    if (fromTag) {
      graphOpts.fromTag = fromTag;
      graphOpts.branchRules = resolveEffectiveBranchRules(gitInfo.repoPath, { dataDir });
    }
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

    const branchRules = resolveEffectiveBranchRules(targetRepoPath, { dataDir });
    const bundle = await git.getDiffBundle(targetRepoPath, {
      mode,
      excludeTests,
      maxTotalBytes,
      branchRules,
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

  // Per-line Git Blame for a single tracked text file (with LRU cache & large-file windowing).
  router.add('GET', '/api/git/blame', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const reqPath = url.searchParams.get('path') || '';
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, reqPath);
    if (isInsideGitDir(relPath)) {
      sendJson(res, 200, {
        available: false,
        reason: 'untracked',
        totalLines: 0,
        startLine: 1,
        endLine: 0,
        truncated: false,
        commits: {},
        lineShas: [],
      });
      return;
    }

    const stat = statSync(targetAbs);
    if (!stat.isFile()) {
      sendJson(res, 400, { error: 'Path is not a file' });
      return;
    }

    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });

    let owningRepoPath = null;
    let owningRelPath = null;
    let headSha = null;

    if (gitInfo.isGitRepo && gitInfo.repoPath) {
      owningRepoPath = rootReal;
      owningRelPath = relPath;
      headSha = gitInfo.headSha ?? null;
    } else if (
      gitInfo.isMultiRepo &&
      Array.isArray(gitInfo.subRepos) &&
      gitInfo.subRepos.length > 0
    ) {
      const owned = findOwningSubRepo(gitInfo.subRepos, relPath);
      if (owned?.repoRelPath) {
        owningRepoPath = owned.subRepo.repoPath;
        owningRelPath = owned.repoRelPath;
        headSha = owned.subRepo.headSha ?? null;
      }
    }

    if (!owningRepoPath || !owningRelPath) {
      sendJson(res, 200, {
        available: false,
        reason: 'not_git_repo',
        totalLines: 0,
        startLine: 1,
        endLine: 0,
        truncated: false,
        commits: {},
        lineShas: [],
      });
      return;
    }

    if (stat.size > MAX_BLAME_FILE_BYTES) {
      sendJson(res, 200, {
        available: false,
        reason: 'too_large',
        totalLines: 0,
        startLine: 1,
        endLine: 0,
        truncated: false,
        commits: {},
        lineShas: [],
      });
      return;
    }

    const buf = readFileSync(targetAbs);
    if (looksBinaryBuffer(buf)) {
      sendJson(res, 200, {
        available: false,
        reason: 'binary',
        totalLines: 0,
        startLine: 1,
        endLine: 0,
        truncated: false,
        commits: {},
        lineShas: [],
      });
      return;
    }

    const text = buf.toString('utf-8');
    const normalizedText = text.replace(/(\r\n|\r|\n)$/, '');
    const totalLines = normalizedText === '' ? 0 : normalizedText.split(/\r\n|\r|\n/).length;
    if (totalLines === 0) {
      sendJson(res, 200, {
        available: true,
        repoPath: owningRepoPath,
        headSha,
        totalLines: 0,
        startLine: 1,
        endLine: 0,
        truncated: false,
        commits: {},
        lineShas: [],
        cached: false,
      });
      return;
    }

    const rawStart = url.searchParams.get('startLine');
    const rawEnd = url.searchParams.get('endLine');
    const hasExplicitRange = rawStart !== null || rawEnd !== null;
    let effStart = 1;
    let effEnd = totalLines;

    if (hasExplicitRange) {
      const parsedStart = rawStart !== null ? Number(rawStart) : 1;
      const parsedEnd = rawEnd !== null ? Number(rawEnd) : parsedStart + BLAME_WINDOW_LINES - 1;
      if (!Number.isFinite(parsedStart) || !Number.isFinite(parsedEnd)) {
        sendJson(res, 400, { error: 'Invalid blame line range' });
        return;
      }
      effStart = Math.max(1, Math.min(totalLines, Math.trunc(parsedStart)));
      effEnd = Math.max(effStart, Math.min(totalLines, Math.trunc(parsedEnd)));
      if (effEnd - effStart + 1 > MAX_BLAME_RANGE_SPAN) {
        effEnd = Math.min(totalLines, effStart + MAX_BLAME_RANGE_SPAN - 1);
      }
    } else if (totalLines > MAX_FULL_BLAME_LINES) {
      effStart = 1;
      effEnd = Math.min(totalLines, BLAME_WINDOW_LINES);
    }

    const truncated = effStart > 1 || effEnd < totalLines;
    const contentHash = createHash('sha256').update(buf).digest('hex');
    const cacheKey = `${owningRepoPath}::${owningRelPath}::${headSha || ''}::${contentHash}::${effStart}-${effEnd}`;

    if (fileBlameCache?.has(cacheKey)) {
      const cached = fileBlameCache.get(cacheKey);
      // Refresh LRU position
      fileBlameCache.delete(cacheKey);
      fileBlameCache.set(cacheKey, cached);
      sendJson(res, 200, { ...cached, cached: true });
      return;
    }

    const blameOpts = truncated || hasExplicitRange ? { startLine: effStart, endLine: effEnd } : {};
    const blameRes =
      typeof git.getFileBlame === 'function'
        ? await git.getFileBlame(owningRepoPath, owningRelPath, blameOpts)
        : {
            available: false,
            reason: 'unavailable',
            commits: {},
            lineShas: [],
            startLine: 1,
            endLine: 0,
          };

    if (!blameRes.available) {
      sendJson(res, 200, {
        available: false,
        reason: blameRes.reason || 'untracked',
        repoPath: owningRepoPath,
        headSha,
        totalLines,
        startLine: effStart,
        endLine: effEnd,
        truncated: false,
        commits: {},
        lineShas: [],
      });
      return;
    }

    const payload = {
      available: true,
      repoPath: owningRepoPath,
      headSha,
      totalLines,
      startLine: blameRes.startLine ?? effStart,
      endLine: blameRes.endLine ?? effEnd,
      truncated,
      commits: blameRes.commits || {},
      lineShas: blameRes.lineShas || [],
    };
    if (fileBlameCache) {
      if (fileBlameCache.size >= MAX_BLAME_CACHE_ENTRIES) {
        const oldestKey = fileBlameCache.keys().next().value;
        if (oldestKey !== undefined) fileBlameCache.delete(oldestKey);
      }
      fileBlameCache.set(cacheKey, payload);
    }
    sendJson(res, 200, { ...payload, cached: false });
  });
}
