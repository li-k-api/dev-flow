import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createGitClient, findOwningSubRepo, parseGitHubSlug } from '../src/git.mjs';
import {
  createGitHubClient,
  ISSUE_DETAIL_JSON_FIELDS,
  ISSUE_LIST_JSON_FIELDS,
} from '../src/github.mjs';

describe('git & github adapters', () => {
  it('parses HTTPS and SSH GitHub remote URLs', () => {
    assert.equal(
      parseGitHubSlug('https://github.com/li-k-api/local-plugin.git'),
      'li-k-api/local-plugin',
    );
    assert.equal(
      parseGitHubSlug('git@github.com:li-k-api/local-plugin.git'),
      'li-k-api/local-plugin',
    );
    assert.equal(parseGitHubSlug('https://gitlab.com/a/b.git'), null);
  });

  it('resolves git repo metadata safely', async () => {
    const calls = [];
    const mockRunner = async (cmd, args) => {
      calls.push([cmd, args]);
      const joined = args.join(' ');
      if (joined === 'rev-parse --show-toplevel') return { stdout: '/tmp/my-repo\n' };
      if (joined === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/issue-7\n' };
      if (joined === 'rev-parse HEAD') return { stdout: 'abcdef1234567890\n' };
      if (joined.includes('--merges HEAD')) return { stdout: '0\n' };
      if (joined === 'status --porcelain') return { stdout: ' M src/app.js\n' };
      if (joined === 'remote get-url origin')
        return { stdout: 'https://github.com/org/repo.git\n' };
      return { stdout: '' };
    };

    const git = createGitClient(mockRunner);
    const info = await git.resolveGitRepo('/tmp/my-repo/sub');
    assert.equal(info.isGitRepo, true);
    assert.equal(info.repoPath, '/tmp/my-repo');
    assert.equal(info.branch, 'feat/issue-7');
    assert.equal(info.shortSha, 'abcdef1');
    assert.equal(info.dirtyCount, 1);
    assert.equal(info.remoteSlug, 'org/repo');
    assert.ok(calls.length >= 5);
  });

  it('preserves git metadata fallbacks when parallel sub-queries fail', async () => {
    const mockRunner = async (_cmd, args) => {
      const joined = args.join(' ');
      if (joined === 'rev-parse --show-toplevel') return { stdout: '/tmp/empty-repo\n' };
      if (joined === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main\n' };
      if (joined === 'rev-parse HEAD') throw new Error('ambiguous argument HEAD');
      if (joined === 'status --porcelain') throw new Error('status failed');
      if (joined === 'remote get-url origin') throw new Error('No such remote origin');
      return { stdout: '' };
    };

    const git = createGitClient(mockRunner);
    const info = await git.resolveGitRepo('/tmp/empty-repo');
    assert.deepEqual(info, {
      isGitRepo: true,
      repoPath: '/tmp/empty-repo',
      branch: 'main',
      headSha: null,
      shortSha: null,
      isMerge: false,
      dirtyCount: 0,
      remoteUrl: null,
      remoteSlug: null,
    });
  });

  it('skips status --porcelain and rev-list --merges when includeStatus/includeMerge are false', async () => {
    const calls = [];
    const mockRunner = async (_cmd, args) => {
      const joined = args.join(' ');
      calls.push(joined);
      if (joined === 'rev-parse --show-toplevel') return { stdout: '/tmp/my-repo\n' };
      if (joined === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/perf\n' };
      if (joined === 'rev-parse HEAD') return { stdout: 'abcdef1234567890\n' };
      if (joined.includes('--merges HEAD')) return { stdout: '1\n' };
      if (joined === 'status --porcelain') return { stdout: ' M src/a.js\n' };
      if (joined === 'remote get-url origin')
        return { stdout: 'https://github.com/org/repo.git\n' };
      return { stdout: '' };
    };

    const git = createGitClient(mockRunner);
    const fastInfo = await git.resolveGitRepo('/tmp/my-repo', {
      includeStatus: false,
      includeMerge: false,
    });
    assert.deepEqual(fastInfo, {
      isGitRepo: true,
      repoPath: '/tmp/my-repo',
      branch: 'feat/perf',
      headSha: 'abcdef1234567890',
      shortSha: 'abcdef1',
      isMerge: false,
      dirtyCount: 0,
      remoteUrl: 'https://github.com/org/repo.git',
      remoteSlug: 'org/repo',
    });
    assert.equal(
      calls.some((c) => c.includes('status --porcelain')),
      false,
    );
    assert.equal(
      calls.some((c) => c.includes('--merges')),
      false,
    );

    calls.length = 0;
    const mergeOnly = await git.resolveGitRepo('/tmp/my-repo', {
      includeStatus: false,
      includeMerge: true,
    });
    assert.equal(mergeOnly.isMerge, true);
    assert.equal(mergeOnly.dirtyCount, 0);
    assert.equal(
      calls.some((c) => c.includes('status --porcelain')),
      false,
    );
    assert.equal(
      calls.some((c) => c.includes('--merges')),
      true,
    );

    calls.length = 0;
    const statusOnly = await git.resolveGitRepo('/tmp/my-repo', {
      includeStatus: true,
      includeMerge: false,
    });
    assert.equal(statusOnly.isMerge, false);
    assert.equal(statusOnly.dirtyCount, 1);
    assert.equal(
      calls.some((c) => c.includes('status --porcelain')),
      true,
    );
    assert.equal(
      calls.some((c) => c.includes('--merges')),
      false,
    );
  });

  it('executes gh issue CRUD commands', async () => {
    const seen = [];
    const mockRunner = async (cmd, args) => {
      seen.push([cmd, ...args]);
      if (args[1] === 'list') {
        return { stdout: JSON.stringify([{ number: 7, title: 'Fix bug', state: 'OPEN' }]) };
      }
      if (args[1] === 'create') {
        return { stdout: 'https://github.com/org/repo/issues/8\n' };
      }
      if (args[1] === 'view') {
        return { stdout: JSON.stringify({ number: 8, title: 'New', state: 'OPEN', comments: [] }) };
      }
      if (args[1] === 'comment') {
        return { stdout: 'https://github.com/org/repo/issues/8#issuecomment-99\n' };
      }
      return { stdout: '' };
    };

    const gh = createGitHubClient(mockRunner);
    const list = await gh.listIssues('/repo', { state: 'open', repoSlug: 'org/repo' });
    assert.equal(list[0].number, 7);

    const listCall = seen.find((c) => c[2] === 'list');
    assert.ok(listCall);
    assert.equal(listCall[listCall.indexOf('--limit') + 1], '30');
    const listFieldsRaw = listCall[listCall.indexOf('--json') + 1];
    assert.equal(listFieldsRaw, ISSUE_LIST_JSON_FIELDS);
    const listFields = listFieldsRaw.split(',');
    assert.deepEqual(listFields, ['number', 'title', 'state', 'labels', 'updatedAt', 'url']);
    assert.equal(listFields.includes('body'), false);
    assert.equal(listFields.includes('comments'), false);

    const detail = await gh.getIssue('/repo', 8, { repoSlug: 'org/repo' });
    assert.equal(detail.number, 8);
    const viewCall = seen.find((c) => c[2] === 'view');
    assert.ok(viewCall);
    const detailFieldsRaw = viewCall[viewCall.indexOf('--json') + 1];
    assert.equal(detailFieldsRaw, ISSUE_DETAIL_JSON_FIELDS);
    const detailFields = detailFieldsRaw.split(',');
    assert.ok(detailFields.includes('body'));
    assert.ok(detailFields.includes('comments'));
    assert.deepEqual(detailFields, [
      'number',
      'title',
      'state',
      'stateReason',
      'labels',
      'assignees',
      'author',
      'createdAt',
      'updatedAt',
      'closedAt',
      'url',
      'body',
      'comments',
    ]);

    const created = await gh.createIssue('/repo', {
      title: 'New',
      body: 'Body',
      labels: ['bug'],
      repoSlug: 'org/repo',
    });
    assert.equal(created.number, 8);

    await gh.closeIssue('/repo', 8, { reason: 'not planned', repoSlug: 'org/repo' });
    const closeCall = seen.find((c) => c[2] === 'close');
    assert.ok(closeCall.includes('not planned'));
  });

  it('parses getGitGraph --decorate=full refs, merge parents, hasMore, and empty repos', async () => {
    const seenArgs = [];
    const sha1 = 'a'.repeat(40);
    const sha2 = 'b'.repeat(40);
    const sha3 = 'c'.repeat(40);

    const mockRunner = async (_cmd, args) => {
      seenArgs.push(args);
      const record1 = [
        sha1,
        'aaaaaaa',
        `${sha2} ${sha3}`,
        'HEAD -> refs/heads/main, tag: refs/tags/v1.0.0, refs/remotes/origin/main',
        'Alice',
        'alice@example.com',
        '2026-11-14T10:00:00Z',
        'Merge feature branch',
      ].join('\x1f');
      const record2 = [
        sha2,
        'bbbbbbb',
        sha3,
        'HEAD, refs/heads/feat/graph, refs/tags/v0.9',
        'Bob',
        'bob@example.com',
        '2026-11-14T09:00:00Z',
        'Add graph parser',
      ].join('\x1f');
      const record3 = [
        sha3,
        'ccccccc',
        '',
        '',
        'Alice',
        'alice@example.com',
        '2026-11-14T08:00:00Z',
        'Initial commit',
      ].join('\x1f');
      return { stdout: `\x1e${record1}\n\x1e${record2}\n\x1e${record3}\n` };
    };

    const git = createGitClient(mockRunner);
    const graph = await git.getGitGraph('/repo', { limit: 2, scope: 'all' });

    assert.ok(seenArgs[0].includes('--all'));
    assert.ok(seenArgs[0].includes('--decorate=full'));
    assert.ok(seenArgs[0].includes('3'));
    assert.equal(graph.hasMore, true);
    assert.equal(graph.commits.length, 2);

    assert.deepEqual(graph.commits[0].parents, [sha2, sha3]);
    assert.deepEqual(graph.commits[0].refs, [
      { type: 'branch', name: 'main', isHead: true },
      { type: 'tag', name: 'v1.0.0' },
      { type: 'remote', name: 'origin/main' },
    ]);
    assert.deepEqual(graph.commits[1].refs, [
      { type: 'head', name: 'HEAD', isHead: true },
      { type: 'branch', name: 'feat/graph' },
      { type: 'tag', name: 'v0.9' },
    ]);

    await git.getGitGraph('/repo', { limit: 10, scope: 'head' });
    assert.ok(seenArgs[1].includes('HEAD'));
    assert.ok(!seenArgs[1].includes('--all'));

    const emptyGit = createGitClient(async () => {
      throw Object.assign(
        new Error("fatal: your current branch 'main' does not have any commits yet"),
        {
          stderr: "fatal: your current branch 'main' does not have any commits yet",
        },
      );
    });
    const emptyRes = await emptyGit.getGitGraph('/empty', { scope: 'head' });
    assert.deepEqual(emptyRes, { commits: [], hasMore: false });
  });

  it('validates SHA and parses commit detail with numstat including binary files', async () => {
    const git = createGitClient(async (_cmd, args) => {
      if (args.includes('--no-patch')) {
        return {
          stdout: `${[
            '1234567890abcdef1234567890abcdef12345678',
            '1234567',
            'abcdef1234567890abcdef1234567890abcdef12',
            'HEAD -> refs/heads/main',
            'Alice',
            'alice@example.com',
            '2026-11-14T11:00:00Z',
            'Update assets and logic',
            'Detailed body line 1\n\nLine 2',
          ].join('\x1f')}\n`,
        };
      }
      if (args.includes('--numstat')) {
        assert.ok(args.includes('-z'));
        return {
          stdout: '12\t3\tsrc/git.mjs\0-\t-\tassets/icon.png\0',
        };
      }
      return { stdout: '' };
    });

    await assert.rejects(
      () => git.getCommitDetail('/repo', 'not-a-sha'),
      (err) => err.status === 400,
    );
    await assert.rejects(
      () => git.getCommitDetail('/repo', 'abc'),
      (err) => err.status === 400,
    );

    const detail = await git.getCommitDetail('/repo', '1234567');
    assert.equal(detail.sha, '1234567890abcdef1234567890abcdef12345678');
    assert.equal(detail.body, 'Detailed body line 1\n\nLine 2');
    assert.deepEqual(detail.refs, [{ type: 'branch', name: 'main', isHead: true }]);
    assert.deepEqual(detail.files, [
      { path: 'src/git.mjs', additions: 12, deletions: 3 },
      { path: 'assets/icon.png', additions: null, deletions: null },
    ]);
  });

  it('integrates with a real temporary git repo for empty, branch, merge, tag, and detail', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'git-graph-int-'));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      const git = createGitClient();

      assert.deepEqual(await git.getGitGraph(repoDir, { scope: 'all' }), {
        commits: [],
        hasMore: false,
      });
      assert.deepEqual(await git.getGitGraph(repoDir, { scope: 'head' }), {
        commits: [],
        hasMore: false,
      });

      writeFileSync(join(repoDir, 'README.md'), 'hello\n');
      run(['add', 'README.md']);
      run(['commit', '-m', 'Initial commit']);

      run(['checkout', '-b', 'feat/branch']);
      writeFileSync(join(repoDir, 'feat.txt'), 'line1\nline2\n');
      run(['add', 'feat.txt']);
      run(['commit', '-m', 'Feature commit', '-m', 'Body text here']);

      run(['checkout', 'main']);
      writeFileSync(join(repoDir, 'main.txt'), 'main\n');
      run(['add', 'main.txt']);
      run(['commit', '-m', 'Main commit']);

      run(['merge', '--no-ff', 'feat/branch', '-m', 'Merge feat/branch']);
      run(['tag', 'v1.0.0']);

      const allGraph = await git.getGitGraph(repoDir, { limit: 2, scope: 'all' });
      assert.equal(allGraph.hasMore, true);
      assert.equal(allGraph.commits.length, 2);
      const mergeCommit = allGraph.commits[0];
      assert.equal(mergeCommit.subject, 'Merge feat/branch');
      assert.equal(mergeCommit.parents.length, 2);
      assert.ok(mergeCommit.refs.some((r) => r.type === 'branch' && r.name === 'main' && r.isHead));
      assert.ok(mergeCommit.refs.some((r) => r.type === 'tag' && r.name === 'v1.0.0'));

      const fullAll = await git.getGitGraph(repoDir, { limit: 20, scope: 'all' });
      assert.equal(fullAll.hasMore, false);
      assert.equal(fullAll.commits.length, 4);

      const featCommit = fullAll.commits.find((c) => c.subject === 'Feature commit');
      assert.ok(featCommit);
      const detail = await git.getCommitDetail(repoDir, featCommit.shortSha);
      assert.equal(detail.sha, featCommit.sha);
      assert.equal(detail.body, 'Body text here');
      assert.deepEqual(detail.files, [{ path: 'feat.txt', additions: 2, deletions: 0 }]);

      // Issue/tag indexing + range filtering
      run(['checkout', '-b', 'feat/issue-42']);
      writeFileSync(join(repoDir, 'issue42.txt'), '42\n');
      run(['add', 'issue42.txt']);
      run(['commit', '-m', 'feat: implement #42']);
      run(['checkout', 'main']);
      run(['merge', '--no-ff', 'feat/issue-42', '-m', "Merge branch 'feat/issue-42'"]);
      run(['tag', 'v1.1.0']);

      writeFileSync(join(repoDir, 'next.txt'), 'next\n');
      run(['add', 'next.txt']);
      run(['commit', '-m', 'feat: unreleased work (#54)']);

      const index = await git.getIssueGitIndex(repoDir);
      assert.equal(index.unreleasedCommitCount, 1);
      assert.equal(index.issues['42'].releaseTag, 'v1.1.0');
      assert.equal(index.issues['54'].releaseTag, null);
      assert.equal(index.issues['54'].hasUnreleasedCommits, true);

      const v11Range = await git.getGitGraph(repoDir, {
        tag: 'v1.1.0',
        prevTag: 'v1.0.0',
        limit: 20,
      });
      assert.equal(v11Range.commits.length, 2);
      assert.ok(v11Range.commits.some((c) => c.subject.includes('#42')));

      const unreleasedRange = await git.getGitGraph(repoDir, { fromTag: 'v1.1.0', limit: 20 });
      assert.equal(unreleasedRange.commits.length, 1);
      assert.equal(unreleasedRange.commits[0].subject, 'feat: unreleased work (#54)');

      await assert.rejects(
        () => git.getGitGraph(repoDir, { tag: '--all' }),
        (err) => err.status === 400,
      );
      await assert.rejects(
        () => git.getGitGraph(repoDir, { tag: 'v1..v2' }),
        (err) => err.status === 400,
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('parses getWorkingTreeStatus (modified, untracked, deleted, renamed, staged, numstat) and getFileDiff', async () => {
    const mockGit = createGitClient(async (_cmd, args) => {
      const joined = args.join(' ');
      if (joined === 'status --porcelain=v1 -uall -z') {
        return {
          stdout: [
            ' M src/app.js',
            'A  src/staged.js',
            ' D old.txt',
            'R  src/new-name.js',
            'src/old-name.js',
            '?? pages/preview.html',
            '',
          ].join('\0'),
        };
      }
      if (joined === 'diff --numstat -z') {
        return { stdout: ['4\t2\tsrc/app.js', '0\t5\told.txt', ''].join('\0') };
      }
      if (joined === 'diff --cached --numstat -z') {
        return {
          stdout: ['10\t0\tsrc/staged.js', '1\t1\t', 'src/old-name.js', 'src/new-name.js', ''].join(
            '\0',
          ),
        };
      }
      if (joined === 'diff HEAD -- src/app.js') {
        return { stdout: 'diff --git a/src/app.js b/src/app.js\n@@ -1 +1 @@\n-old\n+new\n' };
      }
      return { stdout: '' };
    });

    const status = await mockGit.getWorkingTreeStatus('/repo');
    assert.deepEqual(status.files, [
      {
        path: 'src/app.js',
        oldPath: null,
        status: 'M',
        staged: false,
        unstaged: true,
        additions: 4,
        deletions: 2,
      },
      {
        path: 'src/staged.js',
        oldPath: null,
        status: 'A',
        staged: true,
        unstaged: false,
        additions: 10,
        deletions: 0,
      },
      {
        path: 'old.txt',
        oldPath: null,
        status: 'D',
        staged: false,
        unstaged: true,
        additions: 0,
        deletions: 5,
      },
      {
        path: 'src/new-name.js',
        oldPath: 'src/old-name.js',
        status: 'R',
        staged: true,
        unstaged: false,
        additions: 1,
        deletions: 1,
      },
      {
        path: 'pages/preview.html',
        oldPath: null,
        status: '?',
        staged: false,
        unstaged: false,
        additions: null,
        deletions: null,
      },
    ]);

    const diff = await mockGit.getFileDiff('/repo', 'src/app.js');
    assert.match(diff, /\+new/);
    await assert.rejects(
      () => mockGit.getFileDiff('/repo', '../etc/passwd'),
      (err) => err.status === 400,
    );
  });

  it('discovers nested sub-repos, worktree .git files, ignores node_modules/symlinks/depth > maxDepth, and matches findOwningSubRepo', async () => {
    const parentDir = mkdtempSync(join(tmpdir(), 'multi-repo-scan-'));
    const externalRepoDir = mkdtempSync(join(tmpdir(), 'multi-repo-ext-'));
    const runGit = (cwd, args) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      // 1. Depth 1 repo: frontend (with 1 dirty file)
      const frontendDir = join(parentDir, 'frontend');
      mkdirSync(frontendDir, { recursive: true });
      runGit(frontendDir, ['init', '-b', 'main']);
      writeFileSync(join(frontendDir, 'index.html'), '<h1>hi</h1>\n');
      runGit(frontendDir, ['add', 'index.html']);
      runGit(frontendDir, ['commit', '-m', 'init frontend']);
      writeFileSync(join(frontendDir, 'dirty.txt'), 'untracked\n');

      // 2. Depth 2 repo: services/api
      const apiDir = join(parentDir, 'services', 'api');
      mkdirSync(apiDir, { recursive: true });
      runGit(apiDir, ['init', '-b', 'develop']);
      writeFileSync(join(apiDir, 'server.js'), 'console.log(1);\n');
      runGit(apiDir, ['add', 'server.js']);
      runGit(apiDir, ['commit', '-m', 'init api']);

      // 3. Worktree repo (.git file) inside parentDir
      const wtDir = join(parentDir, 'frontend-wt');
      runGit(frontendDir, ['worktree', 'add', '-b', 'feat/wt', wtDir]);

      // 4. Ignored repo inside node_modules
      const ignoredDir = join(parentDir, 'node_modules', 'ignored-repo');
      mkdirSync(ignoredDir, { recursive: true });
      runGit(ignoredDir, ['init', '-b', 'main']);

      // 5. Symlinked external repo (must be skipped)
      runGit(externalRepoDir, ['init', '-b', 'main']);
      symlinkSync(externalRepoDir, join(parentDir, 'symlink-repo'));

      // 6. Depth 4 repo (must be skipped when maxDepth: 3)
      const tooDeepDir = join(parentDir, 'a', 'b', 'c', 'too-deep');
      mkdirSync(tooDeepDir, { recursive: true });
      runGit(tooDeepDir, ['init', '-b', 'main']);

      const git = createGitClient();
      const subRepos = await git.discoverSubRepos(parentDir, { maxDepth: 3, maxRepos: 20 });

      assert.deepEqual(
        subRepos.map((r) => r.relPath),
        ['frontend', 'frontend-wt', 'services/api'],
      );
      const frontend = subRepos.find((r) => r.relPath === 'frontend');
      const api = subRepos.find((r) => r.relPath === 'services/api');
      const wt = subRepos.find((r) => r.relPath === 'frontend-wt');

      assert.equal(frontend.branch, 'main');
      assert.equal(frontend.dirtyCount, 1);
      assert.equal(frontend.repoPath, realpathSync(frontendDir));
      assert.equal(api.branch, 'develop');
      assert.equal(api.dirtyCount, 0);
      assert.equal(wt.branch, 'feat/wt');

      const capped = await git.discoverSubRepos(parentDir, { maxDepth: 3, maxRepos: 2 });
      assert.equal(capped.length, 2);

      // Longest prefix match in findOwningSubRepo
      const nestedCandidate = [
        { relPath: 'services', repoPath: '/x/services' },
        { relPath: 'services/api', repoPath: '/x/services/api' },
      ];
      const match = findOwningSubRepo(nestedCandidate, 'services/api/src/index.ts');
      assert.equal(match?.subRepo.relPath, 'services/api');
      assert.equal(match?.repoRelPath, 'src/index.ts');
      assert.equal(findOwningSubRepo(nestedCandidate, 'other/file.ts'), null);
    } finally {
      rmSync(parentDir, { recursive: true, force: true });
      rmSync(externalRepoDir, { recursive: true, force: true });
    }
  });

  it('lists branch changes since the merge-base, including uncommitted and untracked work', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'git-branch-changes-'));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      const git = createGitClient();
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'keep.txt'), 'keep\n');
      writeFileSync(join(repoDir, 'old-name.txt'), 'rename me\nline two\nline three\n');
      writeFileSync(join(repoDir, 'gone.txt'), 'bye\n');
      run(['add', '.']);
      run(['commit', '-m', 'base']);
      const baseSha = run(['rev-parse', 'HEAD']);

      // main moves on after the branch starts: its changes must not show up.
      run(['checkout', '-b', 'feat/x']);
      run(['checkout', 'main']);
      writeFileSync(join(repoDir, 'main-only.txt'), 'main\n');
      run(['add', '.']);
      run(['commit', '-m', 'main moves']);
      run(['checkout', 'feat/x']);

      writeFileSync(join(repoDir, 'added.txt'), 'a\nb\n');
      run(['mv', 'old-name.txt', 'new-name.txt']);
      run(['rm', '-q', 'gone.txt']);
      run(['add', '.']);
      run(['commit', '-m', 'feature']);
      writeFileSync(join(repoDir, 'keep.txt'), 'keep\nmore\n'); // uncommitted edit
      writeFileSync(join(repoDir, 'scratch.txt'), 'new\n'); // untracked

      const result = await git.getBranchChanges(repoDir);
      assert.equal(result.baseRef, 'main');
      assert.equal(result.mergeBase, baseSha);
      assert.equal(result.branch, 'feat/x');
      assert.equal(result.commitCount, 1);
      const byPath = Object.fromEntries(result.files.map((f) => [f.path, f]));
      assert.deepEqual(Object.keys(byPath), [
        'added.txt',
        'gone.txt',
        'keep.txt',
        'new-name.txt',
        'scratch.txt',
      ]);
      assert.equal(byPath['added.txt'].status, 'A');
      assert.equal(byPath['added.txt'].additions, 2);
      assert.equal(byPath['gone.txt'].status, 'D');
      assert.equal(byPath['keep.txt'].status, 'M');
      assert.equal(byPath['keep.txt'].unstaged, true);
      assert.equal(byPath['new-name.txt'].status, 'R');
      assert.equal(byPath['new-name.txt'].oldPath, 'old-name.txt');
      assert.equal(byPath['scratch.txt'].status, '?');

      // Per-file diff against the merge-base covers the committed part too.
      const addedDiff = await git.getFileDiff(repoDir, 'added.txt', { base: baseSha });
      assert.match(addedDiff, /\+a\n\+b/);
      assert.equal(await git.getFileDiff(repoDir, 'added.txt'), '');
      await assert.rejects(
        git.getFileDiff(repoDir, 'added.txt', { base: 'HEAD~1; rm' }),
        /Invalid diff base/,
      );

      // On the base branch itself there is nothing branch-specific.
      run(['stash', '-u']);
      run(['checkout', 'main']);
      const onMain = await git.getBranchChanges(repoDir);
      assert.equal(onMain.commitCount, 0);
      assert.deepEqual(onMain.files, []);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('reports a missing base branch instead of failing', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'git-branch-nobase-'));
    try {
      execFileSync('git', ['init', '-b', 'trunk'], { cwd: repoDir });
      const result = await createGitClient().getBranchChanges(repoDir);
      assert.equal(result.error, 'no-base');
      assert.deepEqual(result.files, []);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('compares two untracked files outside any repo with git diff --no-index', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'git-compare-'));
    try {
      mkdirSync(join(dir, 'a'));
      writeFileSync(join(dir, 'a', 'left.txt'), 'one\ntwo\nthree\n');
      writeFileSync(join(dir, 'right.txt'), 'one\nTWO\nthree\n');
      writeFileSync(join(dir, 'same.txt'), 'one\ntwo\nthree\n');
      const git = createGitClient();

      const diff = await git.compareFiles(dir, 'a/left.txt', 'right.txt');
      assert.match(diff, /^diff --git a\/a\/left\.txt b\/right\.txt/);
      assert.match(diff, /^-two$/m);
      assert.match(diff, /^\+TWO$/m);
      assert.equal(diff, diff.trimEnd());

      assert.equal(await git.compareFiles(dir, 'a/left.txt', 'same.txt'), '');
      await assert.rejects(git.compareFiles(dir, '../x', 'same.txt'), { status: 400 });
      await assert.rejects(git.compareFiles(dir, 'same.txt', ''), { status: 400 });
      // A real failure (missing file exits with 2+) is not mistaken for "files differ".
      await assert.rejects(git.compareFiles(dir, 'same.txt', 'missing.txt'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles Korean filenames and renames across status, branch changes, commit detail, and diffs even when core.quotePath=true', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-korean-paths-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      run(['config', 'core.quotePath', 'true']);

      mkdirSync(join(repoDir, '문서'), { recursive: true });
      writeFileSync(join(repoDir, '문서/기획 초안.md'), '첫 줄\n둘째 줄\n');
      writeFileSync(
        join(repoDir, '문서/이전 이름.md'),
        '하나\n둘\n셋\n넷\n여섯\n일곱\n여덟\n아홉\n열\n',
      );
      writeFileSync(join(repoDir, '문서/삭제 대상.md'), '지울 줄1\n지울 줄2\n');
      run(['add', '.']);
      run(['commit', '-m', 'chore: 초기 한글 문서 추가']);

      run(['checkout', '-b', 'feat/#1-korean']);
      run(['mv', '문서/이전 이름.md', '문서/새 이름.md']);
      writeFileSync(
        join(repoDir, '문서/새 이름.md'),
        '하나\n둘\n셋\n넷\n다섯\n여섯\n일곱\n여덟\n아홉\n열\n',
      );
      writeFileSync(join(repoDir, '문서/기획 초안.md'), '첫 줄 수정\n둘째 줄\n셋째 줄\n');
      run(['rm', '-q', '문서/삭제 대상.md']);
      writeFileSync(join(repoDir, '문서/[완료]_아이디어.md'), '아이디어 내용\n');
      run(['add', '.']);
      run(['commit', '-m', 'feat: 한글 문서 변경 테스트 (#1)']);
      const commitSha = run(['rev-parse', 'HEAD']);

      const git = createGitClient();

      // 1. Commit detail returns unescaped Korean paths (including renames) with exact counts
      const detail = await git.getCommitDetail(repoDir, commitSha);
      const detailByPath = Object.fromEntries(detail.files.map((f) => [f.path, f]));
      assert.deepEqual(
        detail.files.map((f) => f.path).sort(),
        [
          '문서/[완료]_아이디어.md',
          '문서/기획 초안.md',
          '문서/삭제 대상.md',
          '문서/이전 이름.md => 문서/새 이름.md',
        ].sort(),
      );
      assert.equal(detailByPath['문서/[완료]_아이디어.md'].additions, 1);
      assert.equal(detailByPath['문서/[완료]_아이디어.md'].deletions, 0);
      assert.equal(detailByPath['문서/기획 초안.md'].additions, 2);
      assert.equal(detailByPath['문서/기획 초안.md'].deletions, 1);
      assert.equal(detailByPath['문서/삭제 대상.md'].additions, 0);
      assert.equal(detailByPath['문서/삭제 대상.md'].deletions, 2);
      assert.equal(detailByPath['문서/이전 이름.md => 문서/새 이름.md'].additions, 1);
      assert.equal(detailByPath['문서/이전 이름.md => 문서/새 이름.md'].deletions, 0);

      // 2. Working tree staged + unstaged + untracked Korean files
      writeFileSync(join(repoDir, '문서/기획 초안.md'), '첫 줄 수정\n둘째 줄\n셋째 줄\n넷째 줄\n');
      run(['add', '문서/기획 초안.md']);
      writeFileSync(
        join(repoDir, '문서/새 이름.md'),
        '하나\n둘 수정\n셋\n넷\n다섯\n여섯\n일곱\n여덟\n아홉\n열\n',
      );
      writeFileSync(join(repoDir, '문서/미추적 메모.md'), '새 메모\n');

      const working = await git.getWorkingTreeStatus(repoDir);
      const workingByPath = Object.fromEntries(working.files.map((f) => [f.path, f]));
      assert.equal(workingByPath['문서/기획 초안.md'].staged, true);
      assert.equal(workingByPath['문서/기획 초안.md'].additions, 1);
      assert.equal(workingByPath['문서/기획 초안.md'].deletions, 0);
      assert.equal(workingByPath['문서/새 이름.md'].unstaged, true);
      assert.equal(workingByPath['문서/새 이름.md'].additions, 1);
      assert.equal(workingByPath['문서/새 이름.md'].deletions, 1);
      assert.equal(workingByPath['문서/미추적 메모.md'].status, '?');

      // 3. Branch changes ("PR 전체") includes exact line counts for Korean paths and renames
      const branchChanges = await git.getBranchChanges(repoDir);
      const branchByPath = Object.fromEntries(branchChanges.files.map((f) => [f.path, f]));
      assert.equal(branchByPath['문서/[완료]_아이디어.md'].additions, 1);
      assert.equal(branchByPath['문서/[완료]_아이디어.md'].deletions, 0);
      assert.equal(branchByPath['문서/기획 초안.md'].additions, 3);
      assert.equal(branchByPath['문서/기획 초안.md'].deletions, 1);
      assert.equal(branchByPath['문서/삭제 대상.md'].additions, 0);
      assert.equal(branchByPath['문서/삭제 대상.md'].deletions, 2);
      assert.equal(branchByPath['문서/새 이름.md'].status, 'R');
      assert.equal(branchByPath['문서/새 이름.md'].oldPath, '문서/이전 이름.md');
      assert.equal(branchByPath['문서/새 이름.md'].additions, 2);
      assert.equal(branchByPath['문서/새 이름.md'].deletions, 1);

      // 4. Unified diff and file comparison emit unescaped Korean headers
      const diff = await git.getFileDiff(repoDir, '문서/새 이름.md');
      assert.match(diff, /diff --git a\/문서\/새 이름\.md b\/문서\/새 이름\.md/);
      assert.match(diff, /-둘\n\+둘 수정/);

      const cmp = await git.compareFiles(repoDir, '문서/기획 초안.md', '문서/미추적 메모.md');
      assert.match(cmp, /diff --git a\/문서\/기획 초안\.md b\/문서\/미추적 메모\.md/);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('selects the closest base ref across main, dev, origin/dev, develop, and hotfix branches', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'git-branch-dev-base-'));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      const git = createGitClient();
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'base.txt'), 'base\n');
      run(['add', 'base.txt']);
      run(['commit', '-m', 'chore: initial main commit']);
      const mainSha = run(['rev-parse', 'HEAD']);

      run(['checkout', '-b', 'dev']);
      writeFileSync(join(repoDir, 'dev.txt'), 'dev\n');
      run(['add', 'dev.txt']);
      run(['commit', '-m', 'feat: dev work']);
      const devSha = run(['rev-parse', 'HEAD']);

      // Feature branch from dev compares against dev and excludes dev.txt
      run(['checkout', '-b', 'feat/#3-feature']);
      writeFileSync(join(repoDir, 'feat.txt'), 'feat\n');
      run(['add', 'feat.txt']);
      run(['commit', '-m', 'feat: feature work']);

      const fromDev = await git.getBranchChanges(repoDir);
      assert.equal(fromDev.baseRef, 'dev');
      assert.equal(fromDev.mergeBase, devSha);
      assert.equal(fromDev.commitCount, 1);
      assert.deepEqual(
        fromDev.files.map((f) => f.path),
        ['feat.txt'],
      );

      // When origin/dev points to the same commit, origin/dev is preferred
      run(['update-ref', 'refs/remotes/origin/dev', devSha]);
      const fromOriginDev = await git.getBranchChanges(repoDir);
      assert.equal(fromOriginDev.baseRef, 'origin/dev');

      // When local dev advances ahead of origin/dev, a branch off local dev picks local dev
      run(['checkout', 'dev']);
      writeFileSync(join(repoDir, 'dev-local.txt'), 'dev-local\n');
      run(['add', 'dev-local.txt']);
      run(['commit', '-m', 'feat: local dev work']);
      const localDevSha = run(['rev-parse', 'HEAD']);

      run(['checkout', '-b', 'feat/#3-next']);
      writeFileSync(join(repoDir, 'next.txt'), 'next\n');
      run(['add', 'next.txt']);
      run(['commit', '-m', 'feat: next work']);

      const fromLocalDev = await git.getBranchChanges(repoDir);
      assert.equal(fromLocalDev.baseRef, 'dev');
      assert.equal(fromLocalDev.mergeBase, localDevSha);
      assert.equal(fromLocalDev.commitCount, 1);
      assert.deepEqual(
        fromLocalDev.files.map((f) => f.path),
        ['next.txt'],
      );

      // On dev itself, baseRef is main and changes show main..dev
      run(['checkout', 'dev']);
      const onDev = await git.getBranchChanges(repoDir);
      assert.equal(onDev.baseRef, 'main');
      assert.equal(onDev.mergeBase, mainSha);
      assert.equal(onDev.commitCount, 2);
      assert.deepEqual(
        onDev.files.map((f) => f.path),
        ['dev-local.txt', 'dev.txt'],
      );

      // Hotfix branched directly from main compares against main even when dev is ahead
      run(['checkout', '-b', 'hotfix/urgent', 'main']);
      writeFileSync(join(repoDir, 'hotfix.txt'), 'hotfix\n');
      run(['add', 'hotfix.txt']);
      run(['commit', '-m', 'fix: urgent hotfix']);

      const onHotfix = await git.getBranchChanges(repoDir);
      assert.equal(onHotfix.baseRef, 'main');
      assert.equal(onHotfix.mergeBase, mainSha);
      assert.equal(onHotfix.commitCount, 1);
      assert.deepEqual(
        onHotfix.files.map((f) => f.path),
        ['hotfix.txt'],
      );

      // develop branch behaves the same way
      run(['branch', '-D', 'dev']);
      run(['update-ref', '-d', 'refs/remotes/origin/dev']);
      run(['checkout', '-b', 'develop', 'main']);
      writeFileSync(join(repoDir, 'develop.txt'), 'develop\n');
      run(['add', 'develop.txt']);
      run(['commit', '-m', 'feat: develop work']);
      const developSha = run(['rev-parse', 'HEAD']);

      run(['checkout', '-b', 'feat/#3-develop-child']);
      writeFileSync(join(repoDir, 'child.txt'), 'child\n');
      run(['add', 'child.txt']);
      run(['commit', '-m', 'feat: child work']);

      const fromDevelop = await git.getBranchChanges(repoDir);
      assert.equal(fromDevelop.baseRef, 'develop');
      assert.equal(fromDevelop.mergeBase, developSha);
      assert.deepEqual(
        fromDevelop.files.map((f) => f.path),
        ['child.txt'],
      );

      run(['checkout', 'develop']);
      const onDevelop = await git.getBranchChanges(repoDir);
      assert.equal(onDevelop.baseRef, 'main');
      assert.equal(onDevelop.mergeBase, mainSha);
      assert.deepEqual(
        onDevelop.files.map((f) => f.path),
        ['develop.txt'],
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('scopes unreleased counts and fromTag graphs to release/dev refs rather than temporary HEAD branches', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'git-unreleased-dev-'));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      const git = createGitClient();
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'init.txt'), 'init\n');
      run(['add', 'init.txt']);
      run(['commit', '-m', 'chore: initial release (#1)']);
      run(['tag', 'v1.0.0']);

      run(['checkout', '-b', 'dev']);
      writeFileSync(join(repoDir, 'dev.txt'), 'dev\n');
      run(['add', 'dev.txt']);
      run(['commit', '-m', 'feat: dev feature (#2)']);

      run(['checkout', '-b', 'feat/#8-wip']);
      writeFileSync(join(repoDir, 'wip1.txt'), 'wip1\n');
      run(['add', 'wip1.txt']);
      run(['commit', '-m', 'wip: step 1 (#8)']);
      writeFileSync(join(repoDir, 'wip2.txt'), 'wip2\n');
      run(['add', 'wip2.txt']);
      run(['commit', '-m', 'wip: step 2 (#8)']);

      const index = await git.getIssueGitIndex(repoDir);
      assert.equal(index.unreleasedCommitCount, 1);
      assert.equal(index.issues['2'].hasUnreleasedCommits, true);
      assert.equal(index.issues['2'].releaseTag, null);
      assert.equal(index.issues['8'].hasUnreleasedCommits, false);

      const unreleasedOnWip = await git.getGitGraph(repoDir, { fromTag: 'v1.0.0', limit: 20 });
      assert.deepEqual(
        unreleasedOnWip.commits.map((c) => c.subject),
        ['feat: dev feature (#2)'],
      );

      run(['checkout', 'main']);
      const unreleasedOnMain = await git.getGitGraph(repoDir, { fromTag: 'v1.0.0', limit: 20 });
      assert.deepEqual(
        unreleasedOnMain.commits.map((c) => c.subject),
        ['feat: dev feature (#2)'],
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('scopes getFileWorkingTreeStatus to the target path and skips unnecessary diff calls', async () => {
    const calls = [];
    const mockGit = createGitClient(async (_cmd, args) => {
      calls.push(args);
      const joined = args.join(' ');
      if (joined.startsWith('status --porcelain=v1 -uall -z -- ')) {
        if (args.includes('clean.js')) return { stdout: '' };
        if (args.includes('untracked.js')) return { stdout: '?? untracked.js\0' };
        if (args.includes('unstaged.js')) return { stdout: ' M unstaged.js\0' };
        if (args.includes('staged.js')) return { stdout: 'M  staged.js\0' };
      }
      if (joined === 'diff --numstat -z -- unstaged.js') {
        return { stdout: '3\t1\tunstaged.js\0' };
      }
      if (joined === 'diff --cached --numstat -z -- staged.js') {
        return { stdout: '5\t2\tstaged.js\0' };
      }
      return { stdout: '' };
    });

    await assert.rejects(
      () => mockGit.getFileWorkingTreeStatus('/repo', '../escape.js'),
      (err) => err.status === 400,
    );

    // Clean file: status only, no diff
    calls.length = 0;
    assert.equal(await mockGit.getFileWorkingTreeStatus('/repo', 'clean.js'), null);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('--'));

    // Untracked file: status only, no diff
    calls.length = 0;
    assert.deepEqual(await mockGit.getFileWorkingTreeStatus('/repo', 'untracked.js'), {
      path: 'untracked.js',
      oldPath: null,
      status: '?',
      staged: false,
      unstaged: false,
      additions: null,
      deletions: null,
    });
    assert.equal(calls.length, 1);

    // Unstaged modification: only unstaged diff
    calls.length = 0;
    assert.deepEqual(await mockGit.getFileWorkingTreeStatus('/repo', 'unstaged.js'), {
      path: 'unstaged.js',
      oldPath: null,
      status: 'M',
      staged: false,
      unstaged: true,
      additions: 3,
      deletions: 1,
    });
    assert.equal(calls.length, 2);
    assert.ok(calls[1].includes('diff'));
    assert.equal(calls[1].includes('--cached'), false);

    // Staged modification: only cached diff
    calls.length = 0;
    assert.deepEqual(await mockGit.getFileWorkingTreeStatus('/repo', 'staged.js'), {
      path: 'staged.js',
      oldPath: null,
      status: 'M',
      staged: true,
      unstaged: false,
      additions: 5,
      deletions: 2,
    });
    assert.equal(calls.length, 2);
    assert.ok(calls[1].includes('--cached'));
  });

  it('resolves single-file status accurately in a real git repo (clean, modified, staged, added, renamed, deleted, untracked, Korean NFD)', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-single-status-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      mkdirSync(join(repoDir, '문서'), { recursive: true });
      writeFileSync(join(repoDir, 'clean.txt'), 'same\n');
      writeFileSync(join(repoDir, 'mod.txt'), 'a\nb\n');
      writeFileSync(join(repoDir, 'staged.txt'), 'one\ntwo\n');
      writeFileSync(join(repoDir, 'old-name.txt'), 'line1\nline2\nline3\nline4\nline5\n');
      writeFileSync(join(repoDir, 'gone.txt'), 'bye\n');
      writeFileSync(join(repoDir, '문서/한글.md'), '원본\n');
      run(['add', '.']);
      run(['commit', '-m', 'chore: init']);

      writeFileSync(join(repoDir, 'mod.txt'), 'a\nB\nc\n');
      writeFileSync(join(repoDir, 'staged.txt'), 'one\nTWO\nthree\n');
      run(['add', 'staged.txt']);
      writeFileSync(join(repoDir, 'added.txt'), 'new1\nnew2\n');
      run(['add', 'added.txt']);
      run(['mv', 'old-name.txt', 'new-name.txt']);
      writeFileSync(join(repoDir, 'new-name.txt'), 'line1\nline2\nline3\nline4\nline5\nline6\n');
      run(['add', 'new-name.txt']);
      rmSync(join(repoDir, 'gone.txt'));
      writeFileSync(join(repoDir, 'untracked.txt'), 'scratch\n');
      writeFileSync(join(repoDir, '문서/한글.md'), '원본\n수정\n');

      const git = createGitClient();
      assert.equal(await git.getFileWorkingTreeStatus(repoDir, 'clean.txt'), null);
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'mod.txt'), {
        path: 'mod.txt',
        oldPath: null,
        status: 'M',
        staged: false,
        unstaged: true,
        additions: 2,
        deletions: 1,
      });
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'staged.txt'), {
        path: 'staged.txt',
        oldPath: null,
        status: 'M',
        staged: true,
        unstaged: false,
        additions: 2,
        deletions: 1,
      });
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'added.txt'), {
        path: 'added.txt',
        oldPath: null,
        status: 'A',
        staged: true,
        unstaged: false,
        additions: 2,
        deletions: 0,
      });
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'new-name.txt'), {
        path: 'new-name.txt',
        oldPath: 'old-name.txt',
        status: 'R',
        staged: true,
        unstaged: false,
        additions: 1,
        deletions: 0,
      });
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'gone.txt'), {
        path: 'gone.txt',
        oldPath: null,
        status: 'D',
        staged: false,
        unstaged: true,
        additions: 0,
        deletions: 1,
      });
      assert.deepEqual(await git.getFileWorkingTreeStatus(repoDir, 'untracked.txt'), {
        path: 'untracked.txt',
        oldPath: null,
        status: '?',
        staged: false,
        unstaged: false,
        additions: null,
        deletions: null,
      });
      const koreanNfd = '문서/한글.md'.normalize('NFD');
      const koreanStatus = await git.getFileWorkingTreeStatus(repoDir, koreanNfd);
      assert.equal(koreanStatus?.status, 'M');
      assert.equal(koreanStatus?.additions, 1);
      assert.equal(koreanStatus?.deletions, 0);
      assert.equal(await git.getFileWorkingTreeStatus(repoDir, '문서'), null);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('collects linked local branches in getIssueGitIndex and filters getGitGraph by branch', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-issue-branches-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'a.txt'), 'init\n');
      run(['add', '.']);
      run(['commit', '-m', 'chore: init']);

      run(['checkout', '-b', 'feat/#9-timeline']);
      writeFileSync(join(repoDir, 'b.txt'), 'timeline\n');
      run(['add', '.']);
      run(['commit', '-m', 'feat: add timeline (#9)']);

      // Branch pointing at main's tip commit still links to #15 via branches[]
      run(['checkout', 'main']);
      run(['branch', 'feat/#15-empty']);

      const git = createGitClient();
      const index = await git.getIssueGitIndex(repoDir);
      assert.equal(index.issues['9']?.branches?.length, 1);
      assert.equal(index.issues['9'].branches[0].name, 'feat/#9-timeline');
      assert.equal(index.issues['9'].branches[0].scope, 'local');
      assert.equal(index.issues['15']?.branches?.length, 1);
      assert.equal(index.issues['15'].branches[0].name, 'feat/#15-empty');
      assert.equal(index.issues['15'].commitShas.length, 1);

      const branchGraph = await git.getGitGraph(repoDir, { branch: 'feat/#9-timeline', limit: 10 });
      assert.equal(branchGraph.commits.length, 2);
      assert.equal(branchGraph.commits[0].subject, 'feat: add timeline (#9)');

      await assert.rejects(
        () => git.getGitGraph(repoDir, { branch: '--all' }),
        (err) => err.status === 400,
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('builds bounded diff bundles for auto/staged/working/branch modes and respects excludeTests', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-diff-bundle-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'app.js'), 'const a = 1;\n');
      run(['add', '.']);
      run(['commit', '-m', 'chore: init']);

      run(['checkout', '-b', 'feat/#10-diff']);
      writeFileSync(join(repoDir, 'committed.js'), 'export const x = 1;\n');
      run(['add', '.']);
      run(['commit', '-m', 'feat: committed change']);

      // Staged edit + unstaged edit + untracked text + untracked binary + test + lockfile
      writeFileSync(join(repoDir, 'app.js'), 'const a = 2;\n');
      run(['add', 'app.js']);
      writeFileSync(join(repoDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
      writeFileSync(join(repoDir, 'untracked.js'), 'export const y = 2;\n');
      writeFileSync(join(repoDir, 'app.test.js'), 'test("ok", () => {});\n');
      writeFileSync(join(repoDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

      const git = createGitClient();

      // auto selects staged when staged changes exist
      const autoBundle = await git.getDiffBundle(repoDir, { mode: 'auto' });
      assert.equal(autoBundle.resolvedMode, 'staged');
      assert.equal(autoBundle.branchIssueNumber, 10);
      assert.equal(autoBundle.files.length, 1);
      assert.equal(autoBundle.files[0].path, 'app.js');
      assert.match(autoBundle.diffText, /\+const a = 2;/);

      // working includes untracked text preview, skips lockfile & binary
      const workingBundle = await git.getDiffBundle(repoDir, {
        mode: 'working',
        excludeTests: true,
      });
      assert.equal(workingBundle.resolvedMode, 'working');
      assert.ok(!workingBundle.files.some((f) => f.path === 'app.test.js'));
      assert.equal(
        workingBundle.files.find((f) => f.path === 'package-lock.json')?.skippedReason,
        '자동 생성/락파일 diff 생략',
      );
      assert.equal(workingBundle.files.find((f) => f.path === 'bin.dat')?.isBinary, true);
      assert.match(workingBundle.diffText, /\+export const y = 2;/);

      // branch mode includes committed.js too
      const branchBundle = await git.getDiffBundle(repoDir, { mode: 'branch', excludeTests: true });
      assert.equal(branchBundle.resolvedMode, 'branch');
      assert.equal(branchBundle.baseRef, 'main');
      assert.ok(branchBundle.files.some((f) => f.path === 'committed.js'));
      assert.match(branchBundle.diffText, /\+export const x = 1;/);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('supports stash push/list/show/apply/pop/drop, conflict detection, and repo operation state', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-stash-int-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    try {
      run(['init', '-b', 'main']);
      writeFileSync(join(repoDir, 'file.txt'), 'base\n');
      run(['add', '.']);
      run(['commit', '-m', 'chore: init']);

      const git = createGitClient();
      assert.equal(await git.getRepoOperationState(repoDir), null);
      assert.deepEqual(await git.listStashes(repoDir), []);

      // Clean working tree returns created: false
      const emptyPush = await git.createStash(repoDir, { message: 'empty' });
      assert.deepEqual(emptyPush, { created: false, reason: 'nothing_to_stash' });

      // Stash tracked edit + untracked file
      writeFileSync(join(repoDir, 'file.txt'), 'stash-version\n');
      writeFileSync(join(repoDir, 'scratch.txt'), 'temp\n');
      const pushRes = await git.createStash(repoDir, {
        message: '작업 임시 보관',
        includeUntracked: true,
      });
      assert.equal(pushRes.created, true);

      const stashes = await git.listStashes(repoDir);
      assert.equal(stashes.length, 1);
      assert.equal(stashes[0].ref, 'stash@{0}');
      assert.equal(stashes[0].branch, 'main');
      assert.equal(stashes[0].message, '작업 임시 보관');

      const detail = await git.getStashDetail(repoDir, 'stash@{0}');
      assert.ok(detail.files.some((f) => f.path === 'file.txt'));
      assert.ok(detail.files.some((f) => f.path === 'scratch.txt'));

      // Invalid ref is rejected with 400
      await assert.rejects(
        () => git.getStashDetail(repoDir, 'HEAD'),
        (err) => err.status === 400,
      );
      await assert.rejects(
        () => git.dropStash(repoDir, 'stash@{0}; rm -rf'),
        (err) => err.status === 400,
      );

      // Apply preserves stash
      const applyOk = await git.applyStash(repoDir, 'stash@{0}', { pop: false });
      assert.equal(applyOk.conflict, false);
      assert.equal(applyOk.dropped, false);
      assert.equal((await git.listStashes(repoDir)).length, 1);

      // Reset working tree, then pop removes stash
      run(['checkout', '--', 'file.txt']);
      rmSync(join(repoDir, 'scratch.txt'));
      const popOk = await git.applyStash(repoDir, 'stash@{0}', { pop: true });
      assert.equal(popOk.conflict, false);
      assert.equal(popOk.dropped, true);
      assert.equal((await git.listStashes(repoDir)).length, 0);

      // Induce a real stash pop conflict and confirm stash is preserved
      run(['checkout', '--', 'file.txt']);
      rmSync(join(repoDir, 'scratch.txt'));
      writeFileSync(join(repoDir, 'file.txt'), 'conflicting-stash\n');
      await git.createStash(repoDir, { message: 'conflict test', includeUntracked: false });
      writeFileSync(join(repoDir, 'file.txt'), 'main-new\n');
      run(['add', 'file.txt']);
      run(['commit', '-m', 'feat: advance main']);
      const conflictRes = await git.applyStash(repoDir, 'stash@{0}', { pop: true });
      assert.equal(conflictRes.conflict, true);
      assert.equal(conflictRes.dropped, false);
      assert.deepEqual(conflictRes.conflictFiles, ['file.txt']);
      assert.equal((await git.listStashes(repoDir)).length, 1);

      // Drop stash cleanly
      await git.dropStash(repoDir, 'stash@{0}');
      assert.equal((await git.listStashes(repoDir)).length, 0);

      // Clean conflict and test real merge operation detection
      run(['reset', '--hard', 'HEAD']);
      run(['checkout', '-b', 'feat/conflict']);
      writeFileSync(join(repoDir, 'file.txt'), 'feature-line\n');
      run(['add', 'file.txt']);
      run(['commit', '-m', 'feat: branch edit']);
      run(['checkout', 'main']);
      writeFileSync(join(repoDir, 'file.txt'), 'main-line\n');
      run(['add', 'file.txt']);
      run(['commit', '-m', 'feat: main edit']);
      try {
        run(['merge', 'feat/conflict']);
      } catch {
        // expected conflict
      }
      assert.equal(await git.getRepoOperationState(repoDir), 'merge');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('applies custom branchRules to getBranchChanges, listBranches, and falls back safely when missing', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'git-branch-rules-')));
    const git = createGitClient();
    const run = (args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 't@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 't@example.com',
        },
      });

    try {
      run(['init', '-b', 'prod']);
      writeFileSync(join(repoDir, 'a.txt'), 'v1\n');
      run(['add', 'a.txt']);
      run(['commit', '-m', 'init prod']);

      run(['checkout', '-b', 'staging']);
      writeFileSync(join(repoDir, 'b.txt'), 'staging\n');
      run(['add', 'b.txt']);
      run(['commit', '-m', 'feat: staging commit']);

      run(['checkout', '-b', 'feat/custom-9']);
      writeFileSync(join(repoDir, 'c.txt'), 'feature\n');
      run(['add', 'c.txt']);
      run(['commit', '-m', 'feat: custom work']);

      const branchList = await git.listBranches(repoDir);
      assert.ok(branchList.local.includes('prod'));
      assert.ok(branchList.local.includes('staging'));
      assert.ok(branchList.local.includes('feat/custom-9'));

      const presetChanges = await git.getBranchChanges(repoDir, {
        branchRules: { devBranch: 'staging', mainBranch: 'prod' },
      });
      assert.equal(presetChanges.baseRef, 'staging');
      assert.equal(presetChanges.baseRefSource, 'preset');
      assert.equal(presetChanges.presetFallback, false);
      assert.deepEqual(
        presetChanges.files.map((f) => f.path),
        ['c.txt'],
      );

      // Missing custom branches safely fall back to auto detection
      run(['checkout', '-b', 'main', 'prod']);
      run(['checkout', 'feat/custom-9']);
      const fallbackChanges = await git.getBranchChanges(repoDir, {
        branchRules: { devBranch: 'nonexistent-dev', mainBranch: 'nonexistent-main' },
      });
      assert.equal(fallbackChanges.baseRef, 'main');
      assert.equal(fallbackChanges.baseRefSource, 'auto');
      assert.equal(fallbackChanges.presetFallback, true);

      // On custom devBranch (`staging`), base ref resolves to custom mainBranch (`prod`)
      run(['checkout', 'staging']);
      const devToMain = await git.getBranchChanges(repoDir, {
        branchRules: { devBranch: 'staging', mainBranch: 'prod' },
      });
      assert.equal(devToMain.baseRef, 'prod');
      assert.equal(devToMain.baseRefSource, 'preset');
      assert.equal(devToMain.presetFallback, false);
      assert.deepEqual(
        devToMain.files.map((f) => f.path),
        ['b.txt'],
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
