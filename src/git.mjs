import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isGeneratedOrLockPath, truncateDiffBundle } from './diff-bundle.mjs';
import { isTestPath } from './file-changes.mjs';
import { parseGitBlamePorcelain } from './git-blame.mjs';
import { buildIssueGitIndex, extractIssueNumberFromBranch } from './issue-links.mjs';

const execFileAsync = promisify(execFile);
const COMMIT_SHA_RE = /^[0-9a-f]{4,40}$/i;
const SAFE_GIT_REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/@+#-]{1,128}$/;
const STASH_REF_RE = /^stash@\{\d+\}$/;
const STASH_CONFLICT_ERR_RE = /CONFLICT|could not restore untracked|already exists, no checkout/i;
const NO_COMMITS_ERR_RE =
  /does not have any commits yet|bad default revision|unknown revision|ambiguous argument 'HEAD'/i;
const NOT_FOUND_ERR_RE = /unknown revision|bad object|ambiguous argument/i;

const SUBREPO_SCAN_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.turbo',
  'dist',
  'build',
  '.cache',
  'coverage',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.gradle',
  '.idea',
  '.vscode',
]);

function normalizePosixRelPath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

/**
 * Find the owning sub-repository for a workspace-relative path using longest-prefix match.
 */
export function findOwningSubRepo(subRepos, relPath) {
  const norm = normalizePosixRelPath(relPath);
  if (!norm || !Array.isArray(subRepos) || subRepos.length === 0) return null;

  let bestSub = null;
  let bestRel = '';
  for (const sub of subRepos) {
    const subRel = normalizePosixRelPath(sub?.relPath);
    if (!subRel) continue;
    if (norm === subRel || norm.startsWith(`${subRel}/`)) {
      if (!bestSub || subRel.length > bestRel.length) {
        bestSub = sub;
        bestRel = subRel;
      }
    }
  }
  if (!bestSub) return null;

  return {
    subRepo: bestSub,
    repoRelPath: norm === bestRel ? '' : norm.slice(bestRel.length + 1),
  };
}

function validateGitRef(ref, label) {
  if (typeof ref !== 'string' || !SAFE_GIT_REF_RE.test(ref)) {
    throw Object.assign(new Error(`Invalid ${label}`), { status: 400 });
  }
}

function validateStashRef(ref) {
  if (typeof ref !== 'string' || !STASH_REF_RE.test(ref)) {
    throw Object.assign(new Error('Invalid stash ref'), { status: 400 });
  }
}

function parseUpstreamTrack(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ahead: 0, behind: 0, gone: false };
  }
  const gone = /\bgone\b/i.test(raw);
  const aheadMatch = raw.match(/\bahead\s+(\d+)\b/i);
  const behindMatch = raw.match(/\bbehind\s+(\d+)\b/i);
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
    gone,
  };
}

function parseGitDecorations(decorationsRaw) {
  if (!decorationsRaw?.trim()) return [];
  const refs = [];
  for (const part of decorationsRaw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.startsWith('HEAD -> refs/heads/')) {
      refs.push({
        type: 'branch',
        name: token.slice('HEAD -> refs/heads/'.length),
        isHead: true,
      });
    } else if (token.startsWith('HEAD -> ')) {
      refs.push({
        type: 'branch',
        name: token.slice('HEAD -> '.length),
        isHead: true,
      });
    } else if (token === 'HEAD') {
      refs.push({
        type: 'head',
        name: 'HEAD',
        isHead: true,
      });
    } else if (token.startsWith('refs/heads/')) {
      refs.push({
        type: 'branch',
        name: token.slice('refs/heads/'.length),
      });
    } else if (token.startsWith('refs/remotes/')) {
      refs.push({
        type: 'remote',
        name: token.slice('refs/remotes/'.length),
      });
    } else if (token.startsWith('tag: refs/tags/')) {
      refs.push({
        type: 'tag',
        name: token.slice('tag: refs/tags/'.length),
      });
    } else if (token.startsWith('refs/tags/')) {
      refs.push({
        type: 'tag',
        name: token.slice('refs/tags/'.length),
      });
    }
  }
  return refs;
}

function parseCommitFields(parts) {
  const [
    sha = '',
    shortSha = '',
    parentsRaw = '',
    refsRaw = '',
    authorName = '',
    authorEmail = '',
    authoredAt = '',
    subject = '',
  ] = parts;
  return {
    sha,
    shortSha,
    parents: parentsRaw ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [],
    refs: parseGitDecorations(refsRaw),
    authorName,
    authorEmail,
    authoredAt,
    subject,
  };
}

function normalizeGraphLimit(limit) {
  const num = Number(limit);
  if (!Number.isFinite(num) || num <= 0) return 30;
  return Math.min(Math.trunc(num), 500);
}

export function parseGitHubSlug(remoteUrl) {
  if (typeof remoteUrl !== 'string' || !remoteUrl.trim()) return null;
  const trimmed = remoteUrl.trim();
  // Match https://github.com/owner/repo(.git) or git@github.com:owner/repo(.git)
  const match = trimmed.match(/github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}

function defaultGitRunner(cmd, args, options) {
  return execFileAsync(cmd, ['-c', 'core.quotePath=false', ...args], options);
}

export function createGitClient(runner = defaultGitRunner) {
  async function runGitRaw(cwd, args, { maxBuffer = 2 * 1024 * 1024, timeout = 5000 } = {}) {
    const { stdout } = await runner('git', args, {
      cwd,
      timeout,
      maxBuffer,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    return stdout;
  }

  async function runGit(cwd, args) {
    return (await runGitRaw(cwd, args)).trim();
  }

  async function runGitOrNull(cwd, args) {
    try {
      return await runGit(cwd, args);
    } catch {
      return null;
    }
  }

  async function resolveGitRepo(dirPath, { includeStatus = true, includeMerge = true } = {}) {
    try {
      const topLevel = await runGit(dirPath, ['rev-parse', '--show-toplevel']);
      const [branch, { headSha, isMerge }, dirtyFiles, remoteUrl] = await Promise.all([
        runGitOrNull(topLevel, ['rev-parse', '--abbrev-ref', 'HEAD']),
        (async () => {
          try {
            const sha = await runGit(topLevel, ['rev-parse', 'HEAD']);
            if (!includeMerge) {
              return { headSha: sha, isMerge: false };
            }
            const mergeCount = await runGit(topLevel, [
              'rev-list',
              '--no-walk',
              '--count',
              '--merges',
              'HEAD',
            ]);
            return { headSha: sha, isMerge: mergeCount === '1' };
          } catch {
            return { headSha: null, isMerge: false };
          }
        })(),
        includeStatus
          ? (async () => {
              const porcelain = await runGitOrNull(topLevel, ['status', '--porcelain']);
              return porcelain ? porcelain.split('\n').filter(Boolean) : [];
            })()
          : Promise.resolve([]),
        runGitOrNull(topLevel, ['remote', 'get-url', 'origin']),
      ]);

      return {
        isGitRepo: true,
        repoPath: topLevel,
        branch,
        headSha,
        shortSha: headSha ? headSha.slice(0, 7) : null,
        isMerge,
        dirtyCount: dirtyFiles.length,
        remoteUrl,
        remoteSlug: parseGitHubSlug(remoteUrl),
      };
    } catch {
      return {
        isGitRepo: false,
        repoPath: dirPath,
        branch: null,
        headSha: null,
        shortSha: null,
        isMerge: false,
        dirtyCount: 0,
        remoteUrl: null,
        remoteSlug: null,
      };
    }
  }

  /**
   * List local and remote branch short names for branch-rule suggestions.
   */
  async function listBranches(repoPath) {
    const raw = await runGitRaw(repoPath, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%1f%(refname:short)',
      'refs/heads',
      'refs/remotes',
    ]).catch(() => '');
    const local = [];
    const remote = [];
    const seenLocal = new Set();
    const seenRemote = new Set();
    const all = [];
    const seenAll = new Set();

    for (const rawLine of (raw || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const [fullRef = '', shortRef = ''] = line.split('\x1f');
      if (!fullRef || !shortRef || fullRef.endsWith('/HEAD')) continue;
      if (fullRef.startsWith('refs/remotes/')) {
        if (!seenRemote.has(shortRef)) {
          seenRemote.add(shortRef);
          remote.push(shortRef);
        }
        const stripped = shortRef.startsWith('origin/') ? shortRef.slice('origin/'.length) : '';
        if (stripped && !seenAll.has(stripped)) {
          seenAll.add(stripped);
          all.push(stripped);
        }
      } else {
        if (!seenLocal.has(shortRef)) {
          seenLocal.add(shortRef);
          local.push(shortRef);
        }
        if (!seenAll.has(shortRef)) {
          seenAll.add(shortRef);
          all.push(shortRef);
        }
      }
    }
    return { local, remote, all };
  }

  /**
   * Fetch topological commit graph with full ref decorations.
   */
  async function getGitGraph(
    repoPath,
    {
      limit = 30,
      scope = 'all',
      tag = null,
      prevTag = null,
      fromTag = null,
      branch = null,
      branchRules = null,
    } = {},
  ) {
    const safeLimit = normalizeGraphLimit(limit);
    let targetRefs = [scope === 'all' ? '--all' : 'HEAD'];
    let isCustomRange = false;

    if (tag) {
      validateGitRef(tag, 'tag');
      if (prevTag) {
        validateGitRef(prevTag, 'prevTag');
        targetRefs = [`${prevTag}..${tag}`];
      } else {
        targetRefs = [tag];
      }
      isCustomRange = true;
    } else if (fromTag) {
      validateGitRef(fromTag, 'fromTag');
      const customRefSpecs = [];
      for (const rawName of [branchRules?.mainBranch, branchRules?.devBranch]) {
        if (typeof rawName !== 'string' || !rawName.trim()) continue;
        const clean = rawName.trim().replace(/^refs\/heads\//, '');
        if (!clean || !SAFE_GIT_REF_RE.test(clean)) continue;
        if (clean.startsWith('origin/')) {
          customRefSpecs.push(`refs/remotes/${clean}`);
          customRefSpecs.push(`refs/heads/${clean.slice('origin/'.length)}`);
        } else {
          customRefSpecs.push(`refs/heads/${clean}`);
          customRefSpecs.push(`refs/remotes/origin/${clean}`);
        }
      }
      let releaseRefs = [];
      if (customRefSpecs.length > 0) {
        const customRefsRaw = await runGitOrNull(repoPath, [
          'for-each-ref',
          '--format=%(refname:short)',
          ...Array.from(new Set(customRefSpecs)),
        ]);
        releaseRefs = customRefsRaw
          ? customRefsRaw
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          : [];
      }
      if (releaseRefs.length === 0) {
        const releaseRefsRaw = await runGitOrNull(repoPath, [
          'for-each-ref',
          '--format=%(refname:short)',
          'refs/heads/main',
          'refs/heads/master',
          'refs/heads/dev',
          'refs/heads/develop',
          'refs/remotes/origin/main',
          'refs/remotes/origin/master',
          'refs/remotes/origin/dev',
          'refs/remotes/origin/develop',
        ]);
        releaseRefs = releaseRefsRaw
          ? releaseRefsRaw
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          : [];
      }
      targetRefs = releaseRefs.length > 0 ? [...releaseRefs, `^${fromTag}`] : [`${fromTag}..HEAD`];
      isCustomRange = true;
    } else if (branch) {
      validateGitRef(branch, 'branch');
      targetRefs = [branch];
      isCustomRange = true;
    }

    const args = [
      'log',
      '--topo-order',
      '--parents',
      '--decorate=full',
      '-n',
      String(safeLimit + 1),
      '--format=%x1e%H%x1f%h%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%aI%x1f%s',
      ...targetRefs,
    ];
    if (isCustomRange) {
      args.push('--');
    }

    let raw = '';
    try {
      raw = await runGitRaw(repoPath, args);
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (NO_COMMITS_ERR_RE.test(msg)) {
        return { commits: [], hasMore: false };
      }
      throw err;
    }

    if (!raw?.trim()) {
      return { commits: [], hasMore: false };
    }

    const records = raw.split('\x1e').filter(Boolean);
    const commits = [];
    for (const record of records) {
      const cleanRecord = record.replace(/[\r\n]+$/, '');
      if (!cleanRecord) continue;
      const parts = cleanRecord.split('\x1f');
      if (parts.length < 8) continue;
      const head = parts.slice(0, 7);
      const subject = parts.slice(7).join('\x1f');
      commits.push(parseCommitFields([...head, subject]));
    }

    const hasMore = commits.length > safeLimit;
    return {
      commits: hasMore ? commits.slice(0, safeLimit) : commits,
      hasMore,
    };
  }

  /**
   * Build release tag ownership and issue-commit index from local Git history.
   */
  async function getIssueGitIndex(repoPath, { maxCommits = 1000, branchRules = null } = {}) {
    const num = Number(maxCommits);
    const safeMax = Number.isFinite(num) && num > 0 ? Math.min(Math.trunc(num), 2000) : 1000;

    const [tagsRaw, logRaw, headSha, branchesRaw] = await Promise.all([
      runGitRaw(repoPath, [
        'for-each-ref',
        '--sort=-v:refname',
        '--sort=-creatordate',
        '--format=%(refname:short)%1f%(objectname)%1f%(*objectname)%1f%(creatordate:iso-strict)%1f%(contents:subject)',
        'refs/tags',
      ]).catch(() => ''),
      runGitRaw(
        repoPath,
        [
          'log',
          '--all',
          '--topo-order',
          '--parents',
          '--decorate=full',
          '-n',
          String(safeMax),
          '--format=%x1e%H%x1f%h%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b',
        ],
        { maxBuffer: 8 * 1024 * 1024 },
      ).catch((err) => {
        const msg = `${err?.stderr || ''} ${err?.message || ''}`;
        if (NO_COMMITS_ERR_RE.test(msg)) return '';
        throw err;
      }),
      runGitOrNull(repoPath, ['rev-parse', 'HEAD']),
      runGitRaw(repoPath, [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname)%1f%(refname:short)%1f%(objectname)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:iso-strict)',
        'refs/heads',
        'refs/remotes',
      ]).catch(() => ''),
    ]);

    if (!logRaw?.trim()) {
      return { tags: [], unreleasedCommitCount: 0, issues: {}, commitsBySha: {} };
    }

    const tags = [];
    for (const rawLine of (tagsRaw || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const [name = '', objSha = '', peeledSha = '', date = '', ...msgParts] = line.split('\x1f');
      if (!name) continue;
      tags.push({
        name,
        sha: peeledSha || objSha,
        date,
        message: msgParts.join('\x1f').trim(),
      });
    }

    const branches = [];
    for (const rawLine of (branchesRaw || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const [
        fullRef = '',
        shortRef = '',
        sha = '',
        headMark = '',
        upstreamShort = '',
        trackRaw = '',
        committerDate = '',
      ] = line.split('\x1f');
      if (!fullRef || !shortRef || fullRef.endsWith('/HEAD')) continue;
      const scope = fullRef.startsWith('refs/remotes/') ? 'remote' : 'local';
      branches.push({
        name: shortRef,
        scope,
        sha,
        shortSha: sha ? sha.slice(0, 7) : '',
        isHead: headMark === '*',
        upstream: upstreamShort || null,
        ...parseUpstreamTrack(trackRaw),
        committerDate,
      });
    }

    const commits = [];
    for (const record of logRaw.split('\x1e').filter(Boolean)) {
      const cleanRecord = record.replace(/[\r\n]+$/, '');
      if (!cleanRecord) continue;
      const parts = cleanRecord.split('\x1f');
      if (parts.length < 8) continue;
      const base = parseCommitFields(parts.slice(0, 8));
      const body = parts.slice(8).join('\x1f').trim();
      commits.push({ ...base, body });
    }

    return buildIssueGitIndex({ commits, tags, branches, headSha, branchRules });
  }

  /**
   * Fetch detailed commit metadata, message body, and per-file numstat changes.
   */
  async function getCommitDetail(repoPath, sha) {
    if (typeof sha !== 'string' || !COMMIT_SHA_RE.test(sha)) {
      throw Object.assign(new Error('Invalid commit SHA'), { status: 400 });
    }

    let metaRaw;
    let numstatRaw;
    try {
      [metaRaw, numstatRaw] = await Promise.all([
        runGitRaw(repoPath, [
          'show',
          '--no-patch',
          '--decorate=full',
          '--format=%H%x1f%h%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b',
          sha,
        ]),
        runGitRaw(repoPath, ['show', '--numstat', '-z', '--format=', '--first-parent', sha]),
      ]);
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (NOT_FOUND_ERR_RE.test(msg)) {
        throw Object.assign(new Error(`Commit not found: ${sha}`), { status: 404 });
      }
      throw err;
    }

    const cleanMeta = metaRaw.replace(/[\r\n]+$/, '');
    const parts = cleanMeta.split('\x1f');
    const base = parseCommitFields(parts.slice(0, 8));
    const body = parts.slice(8).join('\x1f').trim();

    const files = parseNumstatEntries(numstatRaw).map((entry) => ({
      path: entry.oldPath ? `${entry.oldPath} => ${entry.path}` : entry.path,
      additions: entry.additions,
      deletions: entry.deletions,
    }));

    return {
      ...base,
      body,
      files,
    };
  }

  function parseStatCount(rawValue) {
    if (rawValue === '-') return null;
    const count = Number(rawValue);
    return Number.isFinite(count) ? count : null;
  }

  function parseNumstatEntries(raw) {
    if (!raw) return [];
    const entries = [];
    if (raw.includes('\0')) {
      const tokens = raw.split('\0');
      for (let i = 0; i < tokens.length; i += 1) {
        const entry = tokens[i].replace(/^[\r\n]+/, '');
        if (!entry) continue;
        const tab1 = entry.indexOf('\t');
        const tab2 = tab1 >= 0 ? entry.indexOf('\t', tab1 + 1) : -1;
        if (tab1 < 0 || tab2 < 0) continue;
        const additions = parseStatCount(entry.slice(0, tab1));
        const deletions = parseStatCount(entry.slice(tab1 + 1, tab2));
        const pathField = entry.slice(tab2 + 1);
        if (pathField === '') {
          // Git `-z --numstat` encodes renames/copies as `<add>\t<del>\t\0<old>\0<new>\0`.
          const oldPath = tokens[i + 1] ?? '';
          const newPath = tokens[i + 2] ?? '';
          i += 2;
          if (!newPath) continue;
          entries.push({ path: newPath, oldPath: oldPath || null, additions, deletions });
        } else {
          entries.push({ path: pathField, oldPath: null, additions, deletions });
        }
      }
      return entries;
    }

    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/\r$/, '');
      if (!line) continue;
      const tab1 = line.indexOf('\t');
      const tab2 = tab1 >= 0 ? line.indexOf('\t', tab1 + 1) : -1;
      if (tab1 < 0 || tab2 < 0) continue;
      const additions = parseStatCount(line.slice(0, tab1));
      const deletions = parseStatCount(line.slice(tab1 + 1, tab2));
      let filePath = line.slice(tab2 + 1);
      let oldPath = null;
      // Normalize git rename paths like "src/{old.js => new.js}" or "old.js => new.js"
      const braceMatch = filePath.match(/^(.*)\{([^}]*) => ([^}]*)\}(.*)$/);
      if (braceMatch) {
        oldPath = `${braceMatch[1]}${braceMatch[2]}${braceMatch[4]}`.replace(/\/+/g, '/');
        filePath = `${braceMatch[1]}${braceMatch[3]}${braceMatch[4]}`.replace(/\/+/g, '/');
      } else if (filePath.includes(' => ')) {
        const renameParts = filePath.split(' => ');
        oldPath = renameParts[0].trim() || null;
        filePath = renameParts.pop().trim();
      }
      entries.push({ path: filePath, oldPath, additions, deletions });
    }
    return entries;
  }

  function parseNumstatMap(raw) {
    const map = new Map();
    for (const entry of parseNumstatEntries(raw)) {
      const stat = {
        additions: entry.additions,
        deletions: entry.deletions,
        oldPath: entry.oldPath ?? null,
      };
      map.set(entry.path, stat);
      const nfcPath = entry.path.normalize('NFC');
      if (!map.has(nfcPath)) {
        map.set(nfcPath, stat);
      }
    }
    return map;
  }

  function lookupNumstat(map, filePath) {
    return map.get(filePath) ?? map.get(filePath.normalize('NFC'));
  }

  function combineStatCount(a, b) {
    if (a === null && b === null) return null;
    if (a === undefined && b === undefined) return null;
    if (a === null || b === null) {
      if (typeof a === 'number') return a;
      if (typeof b === 'number') return b;
      return null;
    }
    return (a ?? 0) + (b ?? 0);
  }

  const UNMERGED_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

  function classifyPorcelainStatus(x, y) {
    const xy = `${x}${y}`;
    if (xy === '??') return '?';
    if (UNMERGED_CODES.has(xy)) return 'U';
    if (x === 'R' || y === 'R') return 'R';
    if (x === 'D' || y === 'D') return 'D';
    if (x === 'A' || y === 'A') return 'A';
    return 'M';
  }

  function parsePorcelainTokens(statusRaw) {
    const tokens = statusRaw.split('\0');
    const items = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const x = entry[0];
      const y = entry[1];
      const filePath = entry.slice(3);
      let oldPath = null;
      if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < tokens.length) {
        oldPath = tokens[i + 1] || null;
        i += 1;
      }
      items.push({
        x,
        y,
        path: filePath,
        oldPath,
        staged: x !== ' ' && x !== '?',
        unstaged: y !== ' ' && y !== '?',
      });
    }
    return items;
  }

  /**
   * Fetch working tree file statuses (staged, unstaged, untracked, renamed, deleted)
   * merged with line addition/deletion counts from git diff --numstat.
   */
  async function getWorkingTreeStatus(repoPath) {
    let statusRaw = '';
    try {
      statusRaw = await runGitRaw(repoPath, ['status', '--porcelain=v1', '-uall', '-z']);
    } catch {
      return { files: [] };
    }

    const [unstagedRaw, stagedRaw] = await Promise.all([
      runGitRaw(repoPath, ['diff', '--numstat', '-z']).catch(() => ''),
      runGitRaw(repoPath, ['diff', '--cached', '--numstat', '-z']).catch(() => ''),
    ]);

    const unstagedStats = parseNumstatMap(unstagedRaw);
    const stagedStats = parseNumstatMap(stagedRaw);
    const files = [];

    for (const item of parsePorcelainTokens(statusRaw)) {
      const status = classifyPorcelainStatus(item.x, item.y);
      const uStat = lookupNumstat(unstagedStats, item.path);
      const sStat = lookupNumstat(stagedStats, item.path);
      const additions =
        uStat || sStat ? combineStatCount(uStat?.additions, sStat?.additions) : null;
      const deletions =
        uStat || sStat ? combineStatCount(uStat?.deletions, sStat?.deletions) : null;

      files.push({
        path: item.path,
        oldPath: item.oldPath,
        status,
        staged: item.staged,
        unstaged: item.unstaged,
        additions,
        deletions,
      });
    }

    return { files };
  }

  /**
   * Fetch working tree status and numstat counts for a single relative file path
   * without scanning the entire repository.
   */
  async function getFileWorkingTreeStatus(repoPath, relPath) {
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }
    const cleanRel = normalizePosixRelPath(relPath);
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }

    const cleanNfc = cleanRel.normalize('NFC');
    const cleanNfd = cleanRel.normalize('NFD');
    const pathspecs = Array.from(new Set([cleanRel, cleanNfc, cleanNfd]));

    let statusRaw = '';
    try {
      statusRaw = await runGitRaw(repoPath, [
        'status',
        '--porcelain=v1',
        '-uall',
        '-z',
        '--',
        ...pathspecs,
      ]);
    } catch {
      return null;
    }
    if (!statusRaw) return null;

    const item = parsePorcelainTokens(statusRaw).find((entry) => {
      const normEntry = normalizePosixRelPath(entry.path);
      return normEntry === cleanRel || normEntry.normalize('NFC') === cleanNfc;
    });
    if (!item) return null;

    if (!item.staged && !item.unstaged) {
      return {
        path: item.path,
        oldPath: item.oldPath,
        status: classifyPorcelainStatus(item.x, item.y),
        staged: false,
        unstaged: false,
        additions: null,
        deletions: null,
      };
    }

    const [unstagedRaw, stagedRaw] = await Promise.all([
      item.unstaged
        ? runGitRaw(repoPath, ['diff', '--numstat', '-z', '--', ...pathspecs]).catch(() => '')
        : Promise.resolve(''),
      item.staged
        ? runGitRaw(
            repoPath,
            item.x === 'A'
              ? ['diff', '--cached', '--numstat', '-z', '-M']
              : ['diff', '--cached', '--numstat', '-z', '--', ...pathspecs],
          ).catch(() => '')
        : Promise.resolve(''),
    ]);

    const unstagedStats = item.unstaged ? parseNumstatMap(unstagedRaw) : new Map();
    const stagedStats = item.staged ? parseNumstatMap(stagedRaw) : new Map();
    const uStat = lookupNumstat(unstagedStats, item.path);
    const sStat = lookupNumstat(stagedStats, item.path);

    let effectiveX = item.x;
    let effectiveOldPath = item.oldPath;
    if (item.x === 'A' && sStat?.oldPath) {
      effectiveX = 'R';
      effectiveOldPath = sStat.oldPath;
    }

    const additions = uStat || sStat ? combineStatCount(uStat?.additions, sStat?.additions) : null;
    const deletions = uStat || sStat ? combineStatCount(uStat?.deletions, sStat?.deletions) : null;

    return {
      path: item.path,
      oldPath: effectiveOldPath,
      status: classifyPorcelainStatus(effectiveX, item.y),
      staged: item.staged,
      unstaged: item.unstaged,
      additions,
      deletions,
    };
  }

  /**
   * Fetch unified diff for a single relative file path in the working tree.
   */
  async function getFileDiff(repoPath, relPath, { base = null } = {}) {
    if (typeof relPath !== 'string' || !relPath.trim()) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }

    // Against a commit (e.g. where the branch left its base): committed and uncommitted changes together.
    if (base) {
      if (typeof base !== 'string' || !/^[0-9a-f]{7,40}$/i.test(base)) {
        throw Object.assign(new Error('Invalid diff base'), { status: 400 });
      }
      const diff = await runGitRaw(repoPath, ['diff', '-M', base, '--', cleanRel]).catch(() => '');
      return diff.trimEnd();
    }

    try {
      const diff = await runGitRaw(repoPath, ['diff', 'HEAD', '--', cleanRel]);
      return diff.trimEnd();
    } catch {
      const [cached, unstaged] = await Promise.all([
        runGitRaw(repoPath, ['diff', '--cached', '--', cleanRel]).catch(() => ''),
        runGitRaw(repoPath, ['diff', '--', cleanRel]).catch(() => ''),
      ]);
      return [cached.trimEnd(), unstaged.trimEnd()].filter(Boolean).join('\n');
    }
  }

  /**
   * Unified diff between two files, given relative to `cwd`; '' when they are identical.
   * Uses `git diff --no-index`, so the files need not be tracked or in the same repo.
   */
  async function compareFiles(cwd, leftPath, rightPath) {
    const clean = (p) => {
      const rel = typeof p === 'string' ? p.replace(/\\/g, '/').replace(/^\/+/, '') : '';
      if (!rel || rel.split('/').includes('..')) {
        throw Object.assign(new Error('Invalid relative path'), { status: 400 });
      }
      return rel;
    };
    const left = clean(leftPath);
    const right = clean(rightPath);
    const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', left, right];
    try {
      await runGitRaw(cwd, args, { maxBuffer: 8 * 1024 * 1024 });
      return '';
    } catch (err) {
      // `--no-index` exits with 1 when the files differ, with the diff on stdout. It also
      // exits with 1 when it can't read a file, but then stdout is empty.
      const diff = err?.code === 1 && typeof err.stdout === 'string' ? err.stdout.trimEnd() : '';
      if (diff) return diff;
      throw err;
    }
  }

  const DEV_BASE_REFS = new Set(['origin/dev', 'origin/develop', 'dev', 'develop']);

  async function pickClosestBaseRef(repoPath, candidates) {
    const existing = [];
    for (let index = 0; index < candidates.length; index += 1) {
      const ref = candidates[index];
      const refSha = await runGitOrNull(repoPath, [
        'rev-parse',
        '--verify',
        '--quiet',
        `${ref}^{commit}`,
      ]);
      if (refSha) {
        existing.push({ ref, refSha, index });
      }
    }
    if (existing.length === 0) return null;

    let best = null;
    for (const item of existing) {
      const mergeBase = await runGitOrNull(repoPath, ['merge-base', item.ref, 'HEAD']);
      if (!mergeBase) continue;
      const countRaw = await runGitOrNull(repoPath, ['rev-list', '--count', `${mergeBase}..HEAD`]);
      const parsedCount = Number(countRaw);
      const headDistance =
        countRaw !== null && Number.isFinite(parsedCount) ? parsedCount : Number.MAX_SAFE_INTEGER;
      const refMoved = item.refSha === mergeBase ? 0 : 1;
      const candidate = { ...item, headDistance, refMoved };
      if (
        !best ||
        candidate.headDistance < best.headDistance ||
        (candidate.headDistance === best.headDistance && candidate.refMoved < best.refMoved) ||
        (candidate.headDistance === best.headDistance &&
          candidate.refMoved === best.refMoved &&
          candidate.index < best.index)
      ) {
        best = candidate;
      }
    }

    return best ? best.ref : existing[0].ref;
  }

  function expandBranchCandidates(rawName) {
    if (typeof rawName !== 'string') return [];
    const clean = rawName.trim().replace(/^refs\/heads\//, '');
    if (!clean || !SAFE_GIT_REF_RE.test(clean)) return [];
    if (clean.startsWith('origin/')) {
      return [clean, clean.slice('origin/'.length)];
    }
    return [clean, `origin/${clean}`];
  }

  /**
   * Resolve base ref along with metadata indicating whether a workspace preset rule matched
   * or safely fell back to automatic detection.
   */
  async function resolveBaseRefDetail(repoPath, currentBranch, { branchRules = null } = {}) {
    const branch =
      currentBranch === undefined
        ? await runGitOrNull(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
        : currentBranch;
    const dedupe = (list) => Array.from(new Set(list.filter(Boolean)));
    const customDev =
      typeof branchRules?.devBranch === 'string' && branchRules.devBranch.trim()
        ? branchRules.devBranch.trim().replace(/^refs\/heads\//, '')
        : null;
    const customMain =
      typeof branchRules?.mainBranch === 'string' && branchRules.mainBranch.trim()
        ? branchRules.mainBranch.trim().replace(/^refs\/heads\//, '')
        : null;
    const hasCustomRules = Boolean(customDev || customMain);

    const isDevBranch = customDev
      ? branch === customDev || (customDev.startsWith('origin/') && branch === customDev.slice(7))
      : branch === 'dev' || branch === 'develop';
    const isMainBranch = customMain
      ? branch === customMain ||
        (customMain.startsWith('origin/') && branch === customMain.slice(7))
      : branch === 'main' || branch === 'master';

    if (hasCustomRules) {
      if (isDevBranch && customMain) {
        const presetMatch = await pickClosestBaseRef(repoPath, expandBranchCandidates(customMain));
        if (presetMatch) {
          return { baseRef: presetMatch, baseRefSource: 'preset', presetFallback: false };
        }
      } else if (isMainBranch && customMain) {
        const presetMatch = await pickClosestBaseRef(repoPath, expandBranchCandidates(customMain));
        if (presetMatch) {
          return { baseRef: presetMatch, baseRefSource: 'preset', presetFallback: false };
        }
      } else if (!isDevBranch && !isMainBranch) {
        const devCandidates = expandBranchCandidates(customDev);
        if (devCandidates.length > 0) {
          const devMatch = await pickClosestBaseRef(repoPath, devCandidates);
          if (devMatch) {
            return { baseRef: devMatch, baseRefSource: 'preset', presetFallback: false };
          }
        }
        const mainCandidates = expandBranchCandidates(customMain);
        if (mainCandidates.length > 0) {
          const mainMatch = await pickClosestBaseRef(repoPath, mainCandidates);
          if (mainMatch) {
            return { baseRef: mainMatch, baseRefSource: 'preset', presetFallback: false };
          }
        }
      }
    }

    const originHead = await runGitOrNull(repoPath, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'refs/remotes/origin/HEAD',
    ]);
    const presetFallback = Boolean(
      (isDevBranch && customMain) ||
        (isMainBranch && customMain) ||
        (!isDevBranch && !isMainBranch && hasCustomRules),
    );

    if (isDevBranch) {
      const primary = dedupe([originHead, 'origin/main', 'origin/master', 'main', 'master']).filter(
        (ref) => !DEV_BASE_REFS.has(ref),
      );
      const primaryMatch = await pickClosestBaseRef(repoPath, primary);
      if (primaryMatch) {
        return { baseRef: primaryMatch, baseRefSource: 'auto', presetFallback };
      }
      const fallback = dedupe([originHead, 'origin/dev', 'origin/develop', 'dev', 'develop']);
      const fallbackMatch = await pickClosestBaseRef(repoPath, fallback);
      return { baseRef: fallbackMatch, baseRefSource: 'auto', presetFallback };
    }

    const candidates = isMainBranch
      ? dedupe([originHead, 'origin/main', 'origin/master', 'main', 'master'])
      : dedupe([
          'origin/dev',
          'origin/develop',
          'dev',
          'develop',
          originHead,
          'origin/main',
          'origin/master',
          'main',
          'master',
        ]);
    const autoMatch = await pickClosestBaseRef(repoPath, candidates);
    return { baseRef: autoMatch, baseRefSource: 'auto', presetFallback };
  }

  /**
   * Everything this branch changes compared with where it left the base branch:
   * its commits plus uncommitted and untracked work (what its pull request will show
   * once everything is committed). Statuses use the working-tree letters.
   */
  async function getBranchChanges(repoPath, { branchRules = null } = {}) {
    const branch = await runGitOrNull(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const { baseRef, baseRefSource, presetFallback } = await resolveBaseRefDetail(
      repoPath,
      branch,
      { branchRules },
    );
    if (!baseRef) {
      return {
        baseRef: null,
        baseRefSource,
        presetFallback,
        mergeBase: null,
        branch,
        commitCount: 0,
        files: [],
        error: 'no-base',
      };
    }
    const mergeBase = await runGitOrNull(repoPath, ['merge-base', baseRef, 'HEAD']);
    if (!mergeBase) {
      return {
        baseRef,
        baseRefSource,
        presetFallback,
        mergeBase: null,
        branch,
        commitCount: 0,
        files: [],
        error: 'no-merge-base',
      };
    }

    const [nameStatusRaw, numstatRaw, untrackedRaw, commitCountRaw, working] = await Promise.all([
      runGitRaw(repoPath, ['diff', '--name-status', '-z', '-M', mergeBase]).catch(() => ''),
      runGitRaw(repoPath, ['diff', '--numstat', '-z', '-M', mergeBase]).catch(() => ''),
      runGitRaw(repoPath, ['ls-files', '--others', '--exclude-standard', '-z']).catch(() => ''),
      runGitOrNull(repoPath, ['rev-list', '--count', `${mergeBase}..HEAD`]),
      getWorkingTreeStatus(repoPath),
    ]);

    const workingByPath = new Map();
    for (const f of working.files || []) {
      workingByPath.set(f.path, f);
      const nfcPath = f.path.normalize('NFC');
      if (!workingByPath.has(nfcPath)) {
        workingByPath.set(nfcPath, f);
      }
    }
    const stats = parseNumstatMap(numstatRaw);
    const files = [];
    const seen = new Set();
    const tokens = nameStatusRaw.split('\0');
    for (let i = 0; i < tokens.length; i += 1) {
      const code = tokens[i];
      if (!code) continue;
      const letter = code[0];
      let oldPath = null;
      let filePath = tokens[i + 1];
      i += 1;
      if (letter === 'R' || letter === 'C') {
        oldPath = filePath || null;
        filePath = tokens[i + 1];
        i += 1;
      }
      if (!filePath) continue;
      let status = 'M';
      if (letter === 'A' || letter === 'C') status = 'A';
      else if (letter === 'D') status = 'D';
      else if (letter === 'R') status = 'R';
      else if (letter === 'U') status = 'U';
      const work = lookupNumstat(workingByPath, filePath);
      const stat = lookupNumstat(stats, filePath);
      seen.add(filePath);
      seen.add(filePath.normalize('NFC'));
      files.push({
        path: filePath,
        oldPath: letter === 'R' ? oldPath : null,
        status,
        staged: Boolean(work?.staged),
        unstaged: Boolean(work?.unstaged),
        additions: stat ? stat.additions : null,
        deletions: stat ? stat.deletions : null,
      });
    }
    for (const filePath of untrackedRaw.split('\0')) {
      if (!filePath || seen.has(filePath) || seen.has(filePath.normalize('NFC'))) continue;
      const work = lookupNumstat(workingByPath, filePath);
      files.push({
        path: filePath,
        oldPath: null,
        status: '?',
        staged: false,
        unstaged: false,
        additions: work?.additions ?? null,
        deletions: work?.deletions ?? null,
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    const commitCount = Number(commitCountRaw);
    return {
      baseRef,
      baseRefSource,
      presetFallback,
      mergeBase,
      branch,
      commitCount: Number.isFinite(commitCount) ? commitCount : 0,
      files,
    };
  }

  /**
   * Discover nested Git repositories under a non-Git parent directory via bounded BFS.
   */
  async function discoverSubRepos(
    rootDir,
    {
      maxDepth = 3,
      maxRepos = 20,
      maxVisitedDirs = 1000,
      includeStatus = true,
      includeMerge = false,
    } = {},
  ) {
    if (typeof rootDir !== 'string' || !rootDir.trim() || !existsSync(rootDir)) {
      return [];
    }

    let rootReal;
    try {
      rootReal = realpathSync(rootDir);
    } catch {
      rootReal = resolve(rootDir);
    }

    const queue = [{ dirAbs: rootReal, relPath: '', depth: 0 }];
    let visitedDirs = 0;
    const candidates = [];

    while (queue.length > 0) {
      if (visitedDirs >= maxVisitedDirs || candidates.length >= maxRepos) break;
      const { dirAbs, relPath, depth } = queue.shift();

      let entries;
      try {
        entries = await readdir(dirAbs, { withFileTypes: true });
      } catch {
        continue;
      }

      if (depth > 0 && entries.some((e) => e.name === '.git')) {
        candidates.push({ dirAbs, relPath });
        continue;
      }

      if (depth >= maxDepth) continue;

      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (visitedDirs >= maxVisitedDirs) break;
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        if (SUBREPO_SCAN_IGNORED_DIRS.has(entry.name)) continue;
        visitedDirs += 1;
        queue.push({
          dirAbs: join(dirAbs, entry.name),
          relPath: relPath ? `${relPath}/${entry.name}` : entry.name,
          depth: depth + 1,
        });
      }
    }

    if (candidates.length === 0) return [];

    const concurrency = 6;
    const resolved = new Array(candidates.length);
    let nextIdx = 0;

    async function worker() {
      while (nextIdx < candidates.length) {
        const idx = nextIdx;
        nextIdx += 1;
        const cand = candidates[idx];
        const info = await resolveGitRepo(cand.dirAbs, { includeStatus, includeMerge });
        resolved[idx] = { cand, info };
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker()),
    );

    const seenRepoPaths = new Set();
    const subRepos = [];
    for (const item of resolved) {
      if (!item?.info?.isGitRepo) continue;
      const { cand, info } = item;
      if (seenRepoPaths.has(info.repoPath)) continue;
      seenRepoPaths.add(info.repoPath);
      subRepos.push({
        name: cand.relPath,
        relPath: cand.relPath,
        repoPath: info.repoPath,
        branch: info.branch,
        headSha: info.headSha,
        shortSha: info.shortSha,
        isMerge: info.isMerge,
        dirtyCount: info.dirtyCount,
        remoteUrl: info.remoteUrl,
        remoteSlug: info.remoteSlug,
      });
    }

    subRepos.sort((a, b) => a.relPath.localeCompare(b.relPath));
    return subRepos;
  }

  /**
   * Collect a bounded diff bundle for AI commit draft or code review prompts.
   */
  async function getDiffBundle(
    repoPath,
    {
      mode = 'auto',
      excludeTests = false,
      maxFileBytes = 6000,
      maxTotalBytes = 32000,
      branchRules = null,
    } = {},
  ) {
    const safeMode =
      mode === 'staged' || mode === 'working' || mode === 'branch' || mode === 'auto'
        ? mode
        : 'auto';

    function synthesizeUntrackedPreview(relPath) {
      const fullPath = join(repoPath, relPath);
      if (!existsSync(fullPath)) return { diff: '', isBinary: false };
      let fd;
      try {
        fd = openSync(fullPath, 'r');
        const probeSize = Math.max(1024, Math.min(maxFileBytes + 512, 65536));
        const buf = Buffer.alloc(probeSize);
        const bytesRead = readSync(fd, buf, 0, probeSize, 0);
        const slice = buf.subarray(0, bytesRead);
        if (slice.subarray(0, Math.min(bytesRead, 8192)).includes(0)) {
          return { diff: '', isBinary: true };
        }
        const text = slice.toString('utf-8');
        const lines = text === '' ? [] : text.split(/\r?\n/);
        const diff = [
          '--- /dev/null',
          `+++ b/${relPath}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map((l) => `+${l}`),
        ].join('\n');
        return { diff, isBinary: false };
      } catch {
        return { diff: '', isBinary: false };
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // Ignore close errors
          }
        }
      }
    }

    const branch = await runGitOrNull(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branchIssueNumber = extractIssueNumberFromBranch(branch, { branchRules });

    let resolvedMode = safeMode;
    let baseRef = null;
    let targetFiles = [];
    let counts = { total: 0, staged: 0, unstaged: 0, untracked: 0 };
    let diffBase = null;

    if (safeMode === 'branch') {
      const bc = await getBranchChanges(repoPath, { branchRules });
      baseRef = bc.baseRef;
      diffBase = bc.mergeBase;
      const allBranchFiles = bc.files || [];
      counts = {
        total: allBranchFiles.length,
        staged: allBranchFiles.filter((f) => f.staged).length,
        unstaged: allBranchFiles.filter((f) => f.unstaged).length,
        untracked: allBranchFiles.filter((f) => f.status === '?').length,
      };
      targetFiles = excludeTests
        ? allBranchFiles.filter((f) => !isTestPath(f.path))
        : allBranchFiles;
    } else {
      const working = await getWorkingTreeStatus(repoPath);
      const allWorking = working.files || [];
      counts = {
        total: allWorking.length,
        staged: allWorking.filter((f) => f.staged).length,
        unstaged: allWorking.filter((f) => f.unstaged).length,
        untracked: allWorking.filter((f) => f.status === '?').length,
      };
      resolvedMode = safeMode === 'auto' ? (counts.staged > 0 ? 'staged' : 'working') : safeMode;
      const filteredByMode =
        resolvedMode === 'staged' ? allWorking.filter((f) => f.staged) : allWorking;
      targetFiles = excludeTests
        ? filteredByMode.filter((f) => !isTestPath(f.path))
        : filteredByMode;
    }

    const entries = await Promise.all(
      targetFiles.map(async (f) => {
        if (isGeneratedOrLockPath(f.path)) {
          return {
            ...f,
            diff: '',
            isBinary: false,
            skippedReason: '자동 생성/락파일 diff 생략',
          };
        }
        if (resolvedMode === 'branch') {
          if (f.status === '?') {
            const preview = synthesizeUntrackedPreview(f.path);
            return { ...f, ...preview };
          }
          const diff = diffBase
            ? await getFileDiff(repoPath, f.path, { base: diffBase }).catch(() => '')
            : '';
          return { ...f, diff, isBinary: f.additions === null && f.deletions === null && !diff };
        }
        if (resolvedMode === 'staged') {
          const diff = await runGitRaw(repoPath, ['diff', '--cached', '-M', '--', f.path]).catch(
            () => '',
          );
          return {
            ...f,
            diff: diff.trimEnd(),
            isBinary: f.additions === null && f.deletions === null && !diff.trim(),
          };
        }
        if (f.status === '?') {
          const preview = synthesizeUntrackedPreview(f.path);
          return { ...f, ...preview };
        }
        const diff = await getFileDiff(repoPath, f.path).catch(() => '');
        return {
          ...f,
          diff,
          isBinary: f.additions === null && f.deletions === null && !diff.trim(),
        };
      }),
    );

    const bundled = truncateDiffBundle(entries, { maxFileBytes, maxTotalBytes });
    return {
      repoPath,
      branch,
      branchIssueNumber,
      mode: safeMode,
      resolvedMode,
      baseRef,
      counts,
      ...bundled,
    };
  }

  /**
   * Detect an in-progress merge, rebase, cherry-pick, or revert operation in `.git`.
   */
  async function getRepoOperationState(repoPath) {
    const rawGitDir = await runGitOrNull(repoPath, ['rev-parse', '--git-dir']);
    if (!rawGitDir) return null;
    const gitDir = isAbsolute(rawGitDir) ? rawGitDir : resolve(repoPath, rawGitDir);
    if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'merge';
    if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) {
      return 'rebase';
    }
    if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
    if (existsSync(join(gitDir, 'REVERT_HEAD'))) return 'revert';
    return null;
  }

  /**
   * List saved Git stashes with parsed branch names and clean messages.
   */
  async function listStashes(repoPath) {
    let raw = '';
    try {
      raw = await runGitRaw(repoPath, [
        'stash',
        'list',
        '--format=%x1e%gd%x1f%H%x1f%h%x1f%aI%x1f%gs',
      ]);
    } catch {
      return [];
    }
    if (!raw?.trim()) return [];
    const stashes = [];
    for (const record of raw.split('\x1e').filter(Boolean)) {
      const cleanRecord = record.replace(/[\r\n]+$/, '');
      if (!cleanRecord) continue;
      const parts = cleanRecord.split('\x1f');
      if (parts.length < 5) continue;
      const [ref = '', sha = '', shortSha = '', createdAt = '', ...subjParts] = parts;
      const rawSubject = subjParts.join('\x1f').trim();
      const idxMatch = ref.match(/^stash@\{(\d+)\}$/);
      const index = idxMatch ? Number(idxMatch[1]) : stashes.length;
      const subjectMatch = rawSubject.match(/^(?:WIP on|On) ([^:]+):\s*(.*)$/);
      const branch = subjectMatch ? subjectMatch[1].trim() : null;
      const message = subjectMatch ? subjectMatch[2].trim() || rawSubject : rawSubject;
      stashes.push({
        ref,
        index,
        sha,
        shortSha,
        createdAt,
        branch,
        message,
      });
    }
    return stashes;
  }

  /**
   * Show changed files and numstat counts inside a single stash entry.
   */
  async function getStashDetail(repoPath, stashRef) {
    validateStashRef(stashRef);
    let numstatRaw = '';
    try {
      numstatRaw = await runGitRaw(repoPath, [
        'stash',
        'show',
        '--include-untracked',
        '--numstat',
        '-z',
        stashRef,
      ]);
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (NOT_FOUND_ERR_RE.test(msg) || /is not a valid reference/i.test(msg)) {
        throw Object.assign(new Error(`Stash not found: ${stashRef}`), { status: 404 });
      }
      numstatRaw = await runGitRaw(repoPath, ['stash', 'show', '--numstat', '-z', stashRef]).catch(
        (fallbackErr) => {
          const fbMsg = `${fallbackErr?.stderr || ''} ${fallbackErr?.message || ''}`;
          if (NOT_FOUND_ERR_RE.test(fbMsg) || /is not a valid reference/i.test(fbMsg)) {
            throw Object.assign(new Error(`Stash not found: ${stashRef}`), { status: 404 });
          }
          throw fallbackErr;
        },
      );
    }
    const files = parseNumstatEntries(numstatRaw).map((entry) => ({
      path: entry.oldPath ? `${entry.oldPath} => ${entry.path}` : entry.path,
      additions: entry.additions,
      deletions: entry.deletions,
    }));
    return { ref: stashRef, files };
  }

  /**
   * Save current working tree changes into a new stash entry.
   */
  async function createStash(repoPath, { message = '', includeUntracked = true } = {}) {
    const cleanMessage = String(message ?? '')
      .replace(/[\r\n\0]+/g, ' ')
      .trim()
      .slice(0, 200);
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('-u');
    if (cleanMessage) args.push('-m', cleanMessage);
    const stdout = await runGitRaw(repoPath, args);
    if (/No local changes to save/i.test(stdout)) {
      return { created: false, reason: 'nothing_to_stash' };
    }
    return { created: true };
  }

  /**
   * Apply or pop a saved stash, returning conflict metadata cleanly instead of throwing 500.
   */
  async function applyStash(repoPath, stashRef, { pop = false } = {}) {
    validateStashRef(stashRef);
    const action = pop ? 'pop' : 'apply';
    try {
      await runGitRaw(repoPath, ['stash', action, stashRef]);
      return { ok: true, conflict: false, dropped: Boolean(pop), conflictFiles: [] };
    } catch (err) {
      const combined = `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`;
      if (STASH_CONFLICT_ERR_RE.test(combined)) {
        const status = await getWorkingTreeStatus(repoPath);
        const conflictFiles = (status.files || [])
          .filter((f) => f.status === 'U')
          .map((f) => f.path);
        return {
          ok: true,
          conflict: true,
          dropped: false,
          conflictFiles,
          message: '스태시 적용 중 충돌이 발생했습니다. 스태시 항목은 보존되었습니다.',
        };
      }
      if (NOT_FOUND_ERR_RE.test(combined) || /is not a valid reference/i.test(combined)) {
        throw Object.assign(new Error(`Stash not found: ${stashRef}`), { status: 404 });
      }
      throw err;
    }
  }

  /**
   * Delete a saved stash entry.
   */
  async function dropStash(repoPath, stashRef) {
    validateStashRef(stashRef);
    try {
      await runGitRaw(repoPath, ['stash', 'drop', stashRef]);
      return { ok: true, ref: stashRef };
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (NOT_FOUND_ERR_RE.test(msg) || /is not a valid reference/i.test(msg)) {
        throw Object.assign(new Error(`Stash not found: ${stashRef}`), { status: 404 });
      }
      throw err;
    }
  }

  /**
   * Fetch line-by-line git blame metadata for a single tracked file.
   * Untracked files and repositories without commits return `{ available: false, reason }`.
   */
  async function getFileBlame(
    repoPath,
    relPath,
    { startLine = null, endLine = null, timeoutMs = 10000 } = {},
  ) {
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }

    const args = ['blame', '--porcelain'];
    let parsedStart = 1;
    if (startLine !== null || endLine !== null) {
      const s = Number(startLine);
      const e = Number(endLine);
      if (!Number.isInteger(s) || !Number.isInteger(e) || s <= 0 || e < s) {
        throw Object.assign(new Error('Invalid blame line range'), { status: 400 });
      }
      parsedStart = s;
      args.push('-L', `${s},${e}`);
    }
    args.push('--', cleanRel);

    let raw = '';
    try {
      raw = await runGitRaw(repoPath, args, {
        maxBuffer: 16 * 1024 * 1024,
        timeout: timeoutMs,
      });
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (NO_COMMITS_ERR_RE.test(msg) || /no commits|bad revision|no such ref/i.test(msg)) {
        return {
          available: false,
          reason: 'no_commits',
          commits: {},
          lineShas: [],
          startLine: 1,
          endLine: 0,
        };
      }
      if (/no such path|not tracked|is outside repository|cannot stat/i.test(msg)) {
        return {
          available: false,
          reason: 'untracked',
          commits: {},
          lineShas: [],
          startLine: 1,
          endLine: 0,
        };
      }
      throw err;
    }

    const parsed = parseGitBlamePorcelain(raw, { startLine: parsedStart });
    return {
      available: true,
      ...parsed,
    };
  }

  /**
   * Read raw file bytes at a specific git ref (`HEAD` or commit SHA); returns `null` when absent.
   */
  async function getFileAtRef(
    repoPath,
    relPath,
    ref = 'HEAD',
    { maxBytes = 4 * 1024 * 1024 } = {},
  ) {
    if (ref !== 'HEAD' && (typeof ref !== 'string' || !/^[0-9a-f]{7,40}$/i.test(ref))) {
      throw Object.assign(new Error('Invalid git ref'), { status: 400 });
    }
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('Invalid relative path'), { status: 400 });
    }

    try {
      const { stdout } = await runner('git', ['show', `${ref}:${cleanRel}`], {
        cwd: repoPath,
        timeout: 5000,
        maxBuffer: maxBytes + 64 * 1024,
        encoding: 'buffer',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      });
      const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''), 'utf-8');
      if (buf.byteLength > maxBytes) {
        throw Object.assign(new Error('File exceeds inline preview size limit'), { status: 413 });
      }
      return buf;
    } catch (err) {
      if (err?.status === 413) throw err;
      const stderr = Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString('utf-8')
        : String(err?.stderr || err?.message || '');
      if (
        /exists on disk, but not in|does not exist in|bad object|unknown revision|invalid object name|path .* not in|no such ref/i.test(
          stderr,
        )
      ) {
        return null;
      }
      throw err;
    }
  }

  return {
    resolveGitRepo,
    discoverSubRepos,
    listBranches,
    getGitGraph,
    getIssueGitIndex,
    getCommitDetail,
    getWorkingTreeStatus,
    getFileWorkingTreeStatus,
    getFileDiff,
    getFileBlame,
    getFileAtRef,
    compareFiles,
    getBranchChanges,
    getDiffBundle,
    getRepoOperationState,
    listStashes,
    getStashDetail,
    createStash,
    applyStash,
    dropStash,
  };
}

export const gitClient = createGitClient();
