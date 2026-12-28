import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createSidecarServer } from '../sidecars/workspace-hub/server.mjs';
import { createGitClient } from '../src/git.mjs';
import { setIssueDriveLink } from '../src/issue-drive-links.mjs';
import { recordHookSessionEvent } from '../src/session-tracker.mjs';

describe('sidecar HTTP + SSE server', () => {
  let dataDir;
  let repoDir;
  let instance;
  let port;
  let listIssuesCalls;
  let listLabelsCalls;
  const token = 'test-secret-token';

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'sidecar-data-'));
    repoDir = mkdtempSync(join(tmpdir(), 'sidecar-repo-'));
    listIssuesCalls = [];
    listLabelsCalls = 0;

    const mockGit = {
      resolveGitRepo: async () => ({
        isGitRepo: true,
        repoPath: repoDir,
        branch: 'main',
        headSha: 'deadbeef1234',
        shortSha: 'deadbee',
        isMerge: false,
        dirtyCount: 0,
        remoteSlug: 'owner/demo',
      }),
    };

    const issues = [
      {
        number: 1,
        title: 'First issue',
        state: 'OPEN',
        labels: [],
        updatedAt: '2026-11-10T00:00:00Z',
      },
    ];

    const mockGithub = {
      listIssues: async (_repoPath, opts) => {
        listIssuesCalls.push(opts);
        return [...issues];
      },
      listLabels: async () => {
        listLabelsCalls += 1;
        return [{ name: 'bug', color: 'd73a4a' }];
      },
      getIssue: async (_r, num) => issues.find((i) => i.number === num) || null,
      createIssue: async (_r, payload) => {
        const created = {
          number: 2,
          title: payload.title,
          body: payload.body,
          state: 'OPEN',
          labels: [],
        };
        issues.push(created);
        return created;
      },
      closeIssue: async (_r, num) => ({ number: num, title: 'First issue', state: 'CLOSED' }),
      commentIssue: async () => ({ url: 'https://github.com/owner/demo/issues/1#issuecomment-10' }),
    };

    instance = createSidecarServer({
      port: 0,
      token,
      dataDir,
      git: mockGit,
      github: mockGithub,
    });
    const started = await instance.start();
    port = started.port;
  });

  afterEach(async () => {
    if (instance) await instance.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('enforces token auth, serves static UI, manages issues, and streams SSE', async () => {
    const base = `http://127.0.0.1:${port}`;

    // 401 without token
    const unauth = await fetch(`${base}/api/state`);
    assert.equal(unauth.status, 401);

    // HTML shell (single-file bundle or dev index.html, no /preload.js)
    const htmlRes = await fetch(`${base}/?token=${token}&conversationId=c1`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.match(htmlText, /<title>Dev Flow<\/title>/);
    assert.ok(!htmlText.includes('/preload.js'), 'legacy preload.js must not be referenced');

    const iconRes = await fetch(`${base}/favicon.ico`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/svg\+xml/);

    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    // Workspace set
    const wsRes = await fetch(`${base}/api/workspace`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceUris: [`file://${repoDir}`], conversationId: 'c1' }),
    });
    assert.equal(wsRes.status, 200);

    // Issues list + cache hit + invalidate on create + force bypass (listLabels skipped by default)
    const listRes = await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(repoDir)}`, {
      headers,
    });
    const listData = await listRes.json();
    assert.equal(listData.issues.length, 1);
    assert.equal(listData.cached, false);
    assert.deepEqual(listData.labels, []);
    assert.equal(listIssuesCalls.length, 1);
    assert.equal(listIssuesCalls[0].limit, 30);
    assert.equal(listLabelsCalls, 0);

    const cachedListRes = await fetch(
      `${base}/api/issues?repoPath=${encodeURIComponent(repoDir)}`,
      { headers },
    );
    const cachedListData = await cachedListRes.json();
    assert.equal(cachedListData.issues.length, 1);
    assert.equal(cachedListData.cached, true);
    assert.deepEqual(cachedListData.labels, []);
    assert.equal(listIssuesCalls.length, 1);
    assert.equal(listLabelsCalls, 0);

    const createRes = await fetch(`${base}/api/issues`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, title: 'Created from test' }),
    });
    assert.equal(createRes.status, 201);

    const afterCreateRes = await fetch(
      `${base}/api/issues?repoPath=${encodeURIComponent(repoDir)}`,
      { headers },
    );
    const afterCreateData = await afterCreateRes.json();
    assert.equal(afterCreateData.cached, false);
    assert.equal(afterCreateData.issues.length, 2);
    assert.equal(listIssuesCalls.length, 2);

    const forcedRes = await fetch(
      `${base}/api/issues?repoPath=${encodeURIComponent(repoDir)}&force=1`,
      { headers },
    );
    const forcedData = await forcedRes.json();
    assert.equal(forcedData.cached, false);
    assert.equal(listIssuesCalls.length, 3);
    assert.equal(listLabelsCalls, 0);

    // Sync endpoint check
    const syncRes = await fetch(
      `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
      { headers },
    );
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.ok(syncData.issuesRev > 0);
    assert.equal(syncData.changed.issues, true);

    // The issue-binding (ledger) route is gone
    const bindRes = await fetch(`${base}/api/context/issue`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, issue: { number: 1, title: 'First issue' } }),
    });
    assert.equal(bindRes.status, 404);

    // Removed intent routes return 404
    const removedIntentRes = await fetch(`${base}/api/intents/draft`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, intent: 'removed' }),
    });
    assert.equal(removedIntentRes.status, 404);

    // Compatibility check when mockGit lacks getGitGraph
    const fallbackGraphRes = await fetch(
      `${base}/api/git/graph?repoPath=${encodeURIComponent(repoDir)}`,
      { headers },
    );
    assert.equal(fallbackGraphRes.status, 200);
    const fallbackGraphJson = await fallbackGraphRes.json();
    assert.equal(fallbackGraphJson.available, true);
    assert.deepEqual(fallbackGraphJson.commits, []);
    assert.equal(fallbackGraphJson.hasMore, false);
  });

  it('serves /api/git/graph and /api/git/commit and handles non-git repos and invalid SHAs', async () => {
    const graphCalls = [];
    const detailCalls = [];
    const gitDataDir = mkdtempSync(join(tmpdir(), 'sidecar-git-data-'));
    const gitRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-git-repo-'));
    const nonGitRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-nongit-'));
    const realNonGitDir = realpathSync(nonGitRepoDir);

    const customServer = createSidecarServer({
      port: 0,
      token,
      dataDir: gitDataDir,
      git: {
        resolveGitRepo: async (p) =>
          p !== realNonGitDir
            ? {
                isGitRepo: true,
                repoPath: gitRepoDir,
                branch: 'main',
                headSha: 'abcdef1234567890',
                shortSha: 'abcdef1',
                isMerge: false,
                dirtyCount: 2,
                remoteSlug: 'owner/demo',
              }
            : {
                isGitRepo: false,
                repoPath: p,
                branch: null,
                headSha: null,
                shortSha: null,
                isMerge: false,
                dirtyCount: 0,
                remoteSlug: null,
              },
        getGitGraph: async (rp, opts) => {
          graphCalls.push({ rp, opts });
          return {
            commits: [
              {
                sha: 'abcdef1234567890abcdef1234567890abcdef12',
                shortSha: 'abcdef1',
                parents: [],
                refs: [{ type: 'branch', name: 'main', isHead: true }],
                authorName: 'Alice',
                authorEmail: 'alice@example.com',
                authoredAt: '2026-11-14T10:00:00Z',
                subject: 'Init',
              },
            ],
            hasMore: true,
          };
        },
        getCommitDetail: async (rp, sha) => {
          detailCalls.push({ rp, sha });
          return {
            sha: 'abcdef1234567890abcdef1234567890abcdef12',
            shortSha: 'abcdef1',
            parents: [],
            refs: [{ type: 'branch', name: 'main', isHead: true }],
            authorName: 'Alice',
            authorEmail: 'alice@example.com',
            authoredAt: '2026-11-14T10:00:00Z',
            subject: 'Init',
            body: 'Full commit body',
            files: [{ path: 'README.md', additions: 5, deletions: 1 }],
          };
        },
      },
      github: {},
    });

    const { port: customPort } = await customServer.start();
    const base = `http://127.0.0.1:${customPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      const graphRes = await fetch(
        `${base}/api/git/graph?repoPath=${encodeURIComponent(gitRepoDir)}&scope=head&limit=15`,
        { headers },
      );
      assert.equal(graphRes.status, 200);
      const graphJson = await graphRes.json();
      assert.equal(graphJson.available, true);
      assert.equal(graphJson.branch, 'main');
      assert.equal(graphJson.headSha, 'abcdef1234567890');
      assert.equal(graphJson.dirtyCount, 2);
      assert.equal(graphJson.hasMore, true);
      assert.equal(graphJson.commits.length, 1);
      assert.deepEqual(graphCalls[0], { rp: gitRepoDir, opts: { limit: 15, scope: 'head' } });

      const tagGraphRes = await fetch(
        `${base}/api/git/graph?repoPath=${encodeURIComponent(gitRepoDir)}&tag=v1.0.0&prevTag=v0.9.0`,
        { headers },
      );
      assert.equal(tagGraphRes.status, 200);
      assert.deepEqual(graphCalls[1], {
        rp: gitRepoDir,
        opts: { limit: 30, scope: 'all', tag: 'v1.0.0', prevTag: 'v0.9.0' },
      });

      const badTagRes = await fetch(
        `${base}/api/git/graph?repoPath=${encodeURIComponent(gitRepoDir)}&tag=--all`,
        { headers },
      );
      assert.equal(badTagRes.status, 400);

      const commitRes = await fetch(
        `${base}/api/git/commit?repoPath=${encodeURIComponent(gitRepoDir)}&sha=abcdef1`,
        { headers },
      );
      assert.equal(commitRes.status, 200);
      const commitJson = await commitRes.json();
      assert.equal(commitJson.commit.body, 'Full commit body');
      assert.equal(commitJson.commit.files[0].path, 'README.md');
      assert.deepEqual(detailCalls[0], { rp: gitRepoDir, sha: 'abcdef1' });

      const badShaRes = await fetch(
        `${base}/api/git/commit?repoPath=${encodeURIComponent(gitRepoDir)}&sha=invalid!`,
        { headers },
      );
      assert.equal(badShaRes.status, 400);

      const shortShaRes = await fetch(
        `${base}/api/git/commit?repoPath=${encodeURIComponent(gitRepoDir)}&sha=abc`,
        { headers },
      );
      assert.equal(shortShaRes.status, 400);

      const nonGitRes = await fetch(
        `${base}/api/git/graph?repoPath=${encodeURIComponent(nonGitRepoDir)}`,
        { headers },
      );
      assert.equal(nonGitRes.status, 200);
      assert.deepEqual(await nonGitRes.json(), {
        available: false,
        reason: 'not_git_repo',
        commits: [],
        hasMore: false,
      });
    } finally {
      await customServer.stop();
      rmSync(gitDataDir, { recursive: true, force: true });
      rmSync(gitRepoDir, { recursive: true, force: true });
      rmSync(nonGitRepoDir, { recursive: true, force: true });
    }
  });

  it('supports SWR stale revalidation with SSE issues event, in-flight dedup, includeLabels, mutations, and gitContextCache', async () => {
    const swrDataDir = mkdtempSync(join(tmpdir(), 'sidecar-swr-data-'));
    const swrRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-swr-repo-'));
    let fakeNow = 1_000_000;
    let resolveGitCalls = 0;
    let listIssuesCount = 0;
    let listLabelsCount = 0;
    let currentIssues = [{ number: 10, title: 'Initial issue', state: 'OPEN', labels: [] }];
    let holdDeferred = null;

    const swrServer = createSidecarServer({
      port: 0,
      token,
      dataDir: swrDataDir,
      now: () => fakeNow,
      git: {
        resolveGitRepo: async () => {
          resolveGitCalls += 1;
          return {
            isGitRepo: true,
            repoPath: swrRepoDir,
            branch: 'main',
            headSha: '11111112222222',
            shortSha: '1111111',
            isMerge: false,
            dirtyCount: 0,
            remoteSlug: 'owner/swr-demo',
          };
        },
      },
      github: {
        listIssues: async () => {
          listIssuesCount += 1;
          if (holdDeferred) {
            await holdDeferred.promise;
          }
          return [...currentIssues];
        },
        listLabels: async () => {
          listLabelsCount += 1;
          return [{ name: 'perf', color: '0e8a16' }];
        },
        editIssue: async (_r, num, patch) => ({
          number: num,
          title: patch.title || 'Edited',
          state: 'OPEN',
        }),
        closeIssue: async (_r, num) => ({ number: num, title: 'Closed', state: 'CLOSED' }),
        reopenIssue: async (_r, num) => ({ number: num, title: 'Reopened', state: 'OPEN' }),
        commentIssue: async () => ({
          url: 'https://github.com/owner/swr-demo/issues/10#issuecomment-1',
        }),
      },
    });

    const { port: swrPort } = await swrServer.start();
    const base = `http://127.0.0.1:${swrPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      // Initial GET /api/sync populates gitContextCache for swrRepoDir (1 call)
      const initialSync = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(swrRepoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
          { headers },
        )
      ).json();
      assert.equal(resolveGitCalls, 1);

      // Initial GET /api/issues hits gitContextCache (still 1 resolveGitRepo call) and populates issuesCache
      const firstRes = await fetch(
        `${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`,
        { headers },
      );
      const firstJson = await firstRes.json();
      assert.equal(firstJson.cached, false);
      assert.equal(firstJson.issues[0].title, 'Initial issue');
      assert.equal(resolveGitCalls, 1);
      assert.equal(listIssuesCount, 1);
      assert.equal(listLabelsCount, 0);

      // includeLabels=1 fetches labels while still hitting fresh issuesCache
      const withLabelsRes = await fetch(
        `${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}&includeLabels=1`,
        { headers },
      );
      const withLabelsJson = await withLabelsRes.json();
      assert.equal(withLabelsJson.cached, true);
      assert.deepEqual(withLabelsJson.labels, [{ name: 'perf', color: '0e8a16' }]);
      assert.equal(listIssuesCount, 1);
      assert.equal(listLabelsCount, 1);

      // Advance clock into SWR window (30s <= age < 300s) and update backend issues
      fakeNow += 35_000;
      currentIssues = [{ number: 10, title: 'Refreshed via SWR', state: 'OPEN', labels: [] }];

      const staleRes = await fetch(
        `${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`,
        { headers },
      );
      const staleJson = await staleRes.json();
      assert.equal(staleJson.cached, true);
      assert.equal(staleJson.stale, true);
      assert.equal(staleJson.issues[0].title, 'Initial issue');

      // Poll /api/sync until background SWR revalidation bumps issuesRev
      const swrDeadline = Date.now() + 3000;
      let swrSynced = false;
      while (Date.now() < swrDeadline) {
        const syncAfter = await (
          await fetch(
            `${base}/api/sync?repoPath=${encodeURIComponent(swrRepoDir)}&sinceGitRev=${initialSync.gitRev}&sinceIssuesRev=${initialSync.issuesRev}`,
            { headers },
          )
        ).json();
        if (syncAfter.changed.issues) {
          swrSynced = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(swrSynced, true);
      assert.equal(listIssuesCount, 2);

      // Subsequent GET sees fresh updated cache
      const freshAfterSwrRes = await fetch(
        `${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`,
        { headers },
      );
      const freshAfterSwrJson = await freshAfterSwrRes.json();
      assert.equal(freshAfterSwrJson.cached, true);
      assert.equal(freshAfterSwrJson.stale, undefined);
      assert.equal(freshAfterSwrJson.issues[0].title, 'Refreshed via SWR');
      assert.equal(listIssuesCount, 2);

      // In-flight deduplication on concurrent force=1 calls
      let releaseFn;
      holdDeferred = {
        promise: new Promise((resolve) => {
          releaseFn = resolve;
        }),
      };
      const [p1, p2] = [
        fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}&force=1`, { headers }),
        fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}&force=1`, { headers }),
      ];
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(listIssuesCount, 3);
      releaseFn();
      holdDeferred = null;
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal((await r1.json()).cached, false);
      assert.equal((await r2.json()).cached, false);
      assert.equal(listIssuesCount, 3);

      // Issue mutations invalidate issuesCache
      await fetch(`${base}/api/issues`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ repoPath: swrRepoDir, number: 10, title: 'Patched' }),
      });
      assert.equal(
        (
          await (
            await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`, {
              headers,
            })
          ).json()
        ).cached,
        false,
      );

      await fetch(`${base}/api/issues/close`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: swrRepoDir, number: 10 }),
      });
      assert.equal(
        (
          await (
            await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`, {
              headers,
            })
          ).json()
        ).cached,
        false,
      );

      await fetch(`${base}/api/issues/reopen`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: swrRepoDir, number: 10 }),
      });
      assert.equal(
        (
          await (
            await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`, {
              headers,
            })
          ).json()
        ).cached,
        false,
      );

      await fetch(`${base}/api/issues/comment`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: swrRepoDir, number: 10, body: 'hi' }),
      });
      assert.equal(
        (
          await (
            await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(swrRepoDir)}`, {
              headers,
            })
          ).json()
        ).cached,
        false,
      );

      // gitContextCache invalidation via POST /api/workspace, intent mutations, and broadcastRepoState
      const beforeWsCalls = resolveGitCalls;
      await fetch(`${base}/api/workspace`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: swrRepoDir }),
      });
      assert.equal(resolveGitCalls, beforeWsCalls + 1);

      const beforeBroadcastCalls = resolveGitCalls;
      await swrServer.broadcastRepoState(swrRepoDir, 'manual-check');
      assert.equal(resolveGitCalls, beforeBroadcastCalls + 1);
    } finally {
      await swrServer.stop();
      rmSync(swrDataDir, { recursive: true, force: true });
      rmSync(swrRepoDir, { recursive: true, force: true });
    }
  });

  it('persists issues SWR cache to disk across server restarts and invalidates disk on mutation', async () => {
    const diskDataDir = mkdtempSync(join(tmpdir(), 'sidecar-disk-data-'));
    const diskRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-disk-repo-'));
    let fakeNow = 2_000_000;
    let listIssuesCount = 0;
    let currentIssues = [
      { number: 1, title: 'Persisted before restart', state: 'OPEN', labels: [] },
    ];

    const makeServer = () =>
      createSidecarServer({
        port: 0,
        token,
        dataDir: diskDataDir,
        now: () => fakeNow,
        git: {
          resolveGitRepo: async () => ({
            isGitRepo: true,
            repoPath: diskRepoDir,
            branch: 'main',
            headSha: '22222223333333',
            shortSha: '2222222',
            isMerge: false,
            dirtyCount: 0,
            remoteSlug: 'owner/disk-demo',
          }),
        },
        github: {
          listIssues: async () => {
            listIssuesCount += 1;
            return [...currentIssues];
          },
          listLabels: async () => [],
          createIssue: async (_r, payload) => {
            const created = { number: 2, title: payload.title, state: 'OPEN', labels: [] };
            currentIssues = [...currentIssues, created];
            return created;
          },
        },
      });

    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };
    const cacheDir = join(diskDataDir, 'cache', 'issues');
    let server1 = null;
    let server2 = null;
    let server3 = null;

    try {
      server1 = makeServer();
      const { port: port1 } = await server1.start();
      const res1 = await fetch(
        `http://127.0.0.1:${port1}/api/issues?repoPath=${encodeURIComponent(diskRepoDir)}`,
        { headers },
      );
      const json1 = await res1.json();
      assert.equal(json1.cached, false);
      assert.equal(json1.issues[0].title, 'Persisted before restart');
      assert.equal(listIssuesCount, 1);
      assert.equal(readdirSync(cacheDir).length, 1);

      await server1.stop();
      server1 = null;

      fakeNow += 40_000;
      currentIssues = [
        { number: 1, title: 'Revalidated after restart', state: 'OPEN', labels: [] },
      ];

      server2 = makeServer();
      const { port: port2 } = await server2.start();
      const base2 = `http://127.0.0.1:${port2}`;

      const initialSync2 = await (
        await fetch(
          `${base2}/api/sync?repoPath=${encodeURIComponent(diskRepoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
          { headers },
        )
      ).json();

      const res2 = await fetch(`${base2}/api/issues?repoPath=${encodeURIComponent(diskRepoDir)}`, {
        headers,
      });
      const json2 = await res2.json();
      assert.equal(json2.cached, true);
      assert.equal(json2.stale, true);
      assert.equal(json2.issues[0].title, 'Persisted before restart');

      const diskDeadline = Date.now() + 3000;
      let diskSynced = false;
      while (Date.now() < diskDeadline) {
        const syncAfter = await (
          await fetch(
            `${base2}/api/sync?repoPath=${encodeURIComponent(diskRepoDir)}&sinceGitRev=${initialSync2.gitRev}&sinceIssuesRev=${initialSync2.issuesRev}`,
            { headers },
          )
        ).json();
        if (syncAfter.changed.issues) {
          diskSynced = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(diskSynced, true);
      assert.equal(listIssuesCount, 2);

      const res2Fresh = await fetch(
        `${base2}/api/issues?repoPath=${encodeURIComponent(diskRepoDir)}`,
        { headers },
      );
      const json2Fresh = await res2Fresh.json();
      assert.equal(json2Fresh.cached, true);
      assert.equal(json2Fresh.stale, undefined);
      assert.equal(json2Fresh.issues[0].title, 'Revalidated after restart');
      assert.equal(listIssuesCount, 2);

      // Mutation clears both memory and disk cache
      const createRes = await fetch(`${base2}/api/issues`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: diskRepoDir, title: 'New issue' }),
      });
      assert.equal(createRes.status, 201);
      assert.equal(readdirSync(cacheDir).length, 0);

      await server2.stop();
      server2 = null;

      server3 = makeServer();
      const { port: port3 } = await server3.start();
      const res3 = await fetch(
        `http://127.0.0.1:${port3}/api/issues?repoPath=${encodeURIComponent(diskRepoDir)}`,
        { headers },
      );
      const json3 = await res3.json();
      assert.equal(json3.cached, false);
      assert.equal(json3.stale, undefined);
      assert.equal(json3.issues.length, 2);
      assert.equal(listIssuesCount, 3);
    } finally {
      if (server1) await server1.stop();
      if (server2) await server2.stop();
      if (server3) await server3.stop();
      rmSync(diskDataDir, { recursive: true, force: true });
      rmSync(diskRepoDir, { recursive: true, force: true });
    }
  });

  it('caches /api/issues/detail for 60s, deduplicates in-flight requests, supports force=1, and invalidates on comment/edit', async () => {
    const detailDataDir = mkdtempSync(join(tmpdir(), 'sidecar-detail-data-'));
    const detailRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-detail-repo-'));
    let fakeNow = 3_000_000;
    let getIssueCalls = 0;
    let issueBody = 'Initial body';
    let holdDeferred = null;

    const detailServer = createSidecarServer({
      port: 0,
      token,
      dataDir: detailDataDir,
      now: () => fakeNow,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: detailRepoDir,
          branch: 'main',
          headSha: '33333334444444',
          shortSha: '3333333',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: 'owner/detail-demo',
        }),
      },
      github: {
        getIssue: async (_r, num) => {
          getIssueCalls += 1;
          if (holdDeferred) {
            await holdDeferred.promise;
          }
          return {
            number: num,
            title: 'Detail issue',
            body: issueBody,
            state: 'OPEN',
            comments: [],
          };
        },
        commentIssue: async () => {
          issueBody = 'Updated after comment';
          return { url: 'https://github.com/owner/detail-demo/issues/7#issuecomment-1' };
        },
        editIssue: async (_r, num, patch) => {
          issueBody = patch.body ?? 'Updated after patch';
          return {
            number: num,
            title: patch.title || 'Detail issue',
            body: issueBody,
            state: 'OPEN',
          };
        },
      },
    });

    const { port: detailPort } = await detailServer.start();
    const base = `http://127.0.0.1:${detailPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      // Concurrent requests share in-flight github.getIssue
      let releaseFn;
      holdDeferred = {
        promise: new Promise((resolve) => {
          releaseFn = resolve;
        }),
      };
      const [p1, p2] = [
        fetch(`${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`, {
          headers,
        }),
        fetch(`${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`, {
          headers,
        }),
      ];
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(getIssueCalls, 1);
      releaseFn();
      holdDeferred = null;
      const [d1, d2] = await Promise.all([p1, p2]);
      const j1 = await d1.json();
      const j2 = await d2.json();
      assert.equal(j1.cached, false);
      assert.equal(j2.cached, false);
      assert.equal(j1.issue.body, 'Initial body');
      assert.equal(getIssueCalls, 1);

      // Within 60s TTL -> cache hit
      fakeNow += 30_000;
      const hitRes = await fetch(
        `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`,
        { headers },
      );
      const hitJson = await hitRes.json();
      assert.equal(hitJson.cached, true);
      assert.equal(hitJson.issue.body, 'Initial body');
      assert.equal(getIssueCalls, 1);

      // force=1 bypasses cache
      const forceRes = await fetch(
        `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7&force=1`,
        { headers },
      );
      const forceJson = await forceRes.json();
      assert.equal(forceJson.cached, false);
      assert.equal(getIssueCalls, 2);

      // Expiry after 60s
      fakeNow += 60_000;
      const expiredRes = await fetch(
        `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`,
        { headers },
      );
      assert.equal((await expiredRes.json()).cached, false);
      assert.equal(getIssueCalls, 3);

      // POST /api/issues/comment invalidates issueDetailCache
      await fetch(`${base}/api/issues/comment`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: detailRepoDir, number: 7, body: 'hello' }),
      });
      const afterCommentRes = await fetch(
        `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`,
        { headers },
      );
      const afterCommentJson = await afterCommentRes.json();
      assert.equal(afterCommentJson.cached, false);
      assert.equal(afterCommentJson.issue.body, 'Updated after comment');
      assert.equal(getIssueCalls, 4);

      // Cache hit again, then PATCH /api/issues invalidates it
      const hitAfterComment = await (
        await fetch(
          `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`,
          { headers },
        )
      ).json();
      assert.equal(hitAfterComment.cached, true);
      assert.equal(getIssueCalls, 4);

      await fetch(`${base}/api/issues`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ repoPath: detailRepoDir, number: 7, body: 'Patched body' }),
      });
      const afterPatchRes = await fetch(
        `${base}/api/issues/detail?repoPath=${encodeURIComponent(detailRepoDir)}&number=7`,
        { headers },
      );
      const afterPatchJson = await afterPatchRes.json();
      assert.equal(afterPatchJson.cached, false);
      assert.equal(afterPatchJson.issue.body, 'Patched body');
      assert.equal(getIssueCalls, 5);
    } finally {
      await detailServer.stop();
      rmSync(detailDataDir, { recursive: true, force: true });
      rmSync(detailRepoDir, { recursive: true, force: true });
    }
  });

  it('uses lightweight resolveRepoContext on non-status routes and upgrades cache for full routes', async () => {
    const ctxDataDir = mkdtempSync(join(tmpdir(), 'sidecar-ctx-data-'));
    const ctxRepoDir = mkdtempSync(join(tmpdir(), 'sidecar-ctx-repo-'));
    const fakeNow = 4_000_000;
    const resolveCalls = [];

    const ctxServer = createSidecarServer({
      port: 0,
      token,
      dataDir: ctxDataDir,
      now: () => fakeNow,
      git: {
        resolveGitRepo: async (_dir, opts) => {
          resolveCalls.push(opts);
          return {
            isGitRepo: true,
            repoPath: ctxRepoDir,
            branch: 'main',
            headSha: '44444445555555',
            shortSha: '4444444',
            isMerge: false,
            dirtyCount: opts?.includeStatus === false ? 0 : 3,
            remoteSlug: 'owner/ctx-demo',
          };
        },
        getCommitDetail: async (_r, sha) => ({ sha, subject: 'Commit' }),
      },
      github: {
        listIssues: async () => [],
        getIssue: async (_r, num) => ({ number: num, title: 'Ctx issue', state: 'OPEN' }),
      },
    });

    const { port: ctxPort } = await ctxServer.start();
    const base = `http://127.0.0.1:${ctxPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      // Cold /api/issues requests lightweight git context
      await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(ctxRepoDir)}`, { headers });
      assert.deepEqual(resolveCalls, [{ includeStatus: false, includeMerge: false }]);

      // Subsequent lightweight routes reuse lightweight gitContextCache
      await fetch(`${base}/api/issues/detail?repoPath=${encodeURIComponent(ctxRepoDir)}&number=1`, {
        headers,
      });
      await fetch(`${base}/api/git/commit?repoPath=${encodeURIComponent(ctxRepoDir)}&sha=4444444`, {
        headers,
      });
      assert.equal(resolveCalls.length, 1);

      // /api/state requires includeStatus & includeMerge, so it bypasses lightweight cache entry and upgrades it
      const stateRes = await fetch(`${base}/api/state?repoPath=${encodeURIComponent(ctxRepoDir)}`, {
        headers,
      });
      const stateJson = await stateRes.json();
      assert.equal(stateJson.git.dirtyCount, 3);
      assert.deepEqual(resolveCalls, [
        { includeStatus: false, includeMerge: false },
        { includeStatus: true, includeMerge: true },
      ]);

      // Subsequent lightweight route reuses the upgraded full cache entry
      await fetch(`${base}/api/issues?repoPath=${encodeURIComponent(ctxRepoDir)}&force=1`, {
        headers,
      });
      assert.equal(resolveCalls.length, 2);
    } finally {
      await ctxServer.stop();
      rmSync(ctxDataDir, { recursive: true, force: true });
      rmSync(ctxRepoDir, { recursive: true, force: true });
    }
  });

  it('serves /api/files/tree, /api/files/content, /api/files/preview, /api/files/raw and blocks path traversal', async () => {
    const filesDataDir = mkdtempSync(join(tmpdir(), 'sidecar-files-data-'));
    const filesRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-files-repo-')));
    const outsideFile = join(tmpdir(), `devflow-outside-${Date.now()}.txt`);
    writeFileSync(outsideFile, 'secret');

    mkdirSync(join(filesRepoDir, 'pages', 'css'), { recursive: true });
    mkdirSync(join(filesRepoDir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(filesRepoDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(
      join(filesRepoDir, 'pages', 'index.html'),
      [
        '<!DOCTYPE html>',
        '<html>',
        '  <head><link rel="stylesheet" href="css/site.css" /></head>',
        '  <body>',
        '    <button id="save">저장</button>',
        '  </body>',
        '</html>',
      ].join('\n'),
    );
    writeFileSync(join(filesRepoDir, 'pages', 'css', 'site.css'), 'body { color: #111; }\n');
    writeFileSync(join(filesRepoDir, 'app.js'), 'console.log("hi");\n');
    writeFileSync(join(filesRepoDir, 'README.md'), '# Docs\n');
    writeFileSync(join(filesRepoDir, 'data.json'), '{"ok":true}\n');
    writeFileSync(join(filesRepoDir, 'table.csv'), 'a,b\n1,2\n');
    writeFileSync(join(filesRepoDir, '.env.local'), 'PORT=8080\n');
    writeFileSync(
      join(filesRepoDir, 'icon.svg'),
      '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" /></svg>\n',
    );
    writeFileSync(join(filesRepoDir, 'doc.pdf'), Buffer.from('%PDF-1.4\n\x00'));
    writeFileSync(join(filesRepoDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    try {
      symlinkSync(outsideFile, join(filesRepoDir, 'escape-link.txt'));
    } catch {
      // Skip symlink if OS forbids
    }

    const filesServer = createSidecarServer({
      port: 0,
      token,
      dataDir: filesDataDir,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: filesRepoDir,
          branch: 'main',
          headSha: 'abc1234',
          shortSha: 'abc1234',
          isMerge: false,
          dirtyCount: 2,
          remoteSlug: null,
        }),
        getWorkingTreeStatus: async () => ({
          files: [
            {
              path: 'pages/index.html',
              oldPath: null,
              status: 'M',
              staged: false,
              unstaged: true,
              additions: 2,
              deletions: 1,
            },
            {
              path: 'removed.txt',
              oldPath: null,
              status: 'D',
              staged: false,
              unstaged: true,
              additions: 0,
              deletions: 3,
            },
          ],
        }),
        getFileDiff: async (_rp, rel) => `diff --git a/${rel} b/${rel}\n+changed`,
      },
      github: {},
    });

    const { port: filesPort } = await filesServer.start();
    const base = `http://127.0.0.1:${filesPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      // Tree hides node_modules by default, includes changedCount on pages/, includes deleted node
      const treeRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(filesRepoDir)}`,
        { headers },
      );
      assert.equal(treeRes.status, 200);
      const treeJson = await treeRes.json();
      assert.equal(treeJson.changedFiles.length, 2);
      assert.equal(
        treeJson.tree.some((n) => n.name === 'node_modules'),
        false,
      );
      const pagesDir = treeJson.tree.find((n) => n.name === 'pages');
      assert.ok(pagesDir);
      assert.equal(pagesDir.changedCount, 1);
      const deletedNode = treeJson.tree.find((n) => n.name === 'removed.txt');
      assert.equal(deletedNode?.status, 'D');

      // includeIgnored=1 includes node_modules
      const ignoredTreeJson = await (
        await fetch(
          `${base}/api/files/tree?repoPath=${encodeURIComponent(filesRepoDir)}&includeIgnored=1`,
          { headers },
        )
      ).json();
      assert.equal(
        ignoredTreeJson.tree.some((n) => n.name === 'node_modules'),
        true,
      );

      // Content for HTML includes source & diff
      const htmlContentJson = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(filesRepoDir)}&path=${encodeURIComponent('pages/index.html')}`,
          { headers },
        )
      ).json();
      assert.equal(htmlContentJson.isHtml, true);
      assert.equal(htmlContentJson.previewKind, 'html');
      assert.equal(htmlContentJson.lineCount, 7);
      assert.match(htmlContentJson.diff, /\+changed/);

      // previewKind detection for developer file types
      const previewExpectations = [
        ['README.md', 'markdown'],
        ['data.json', 'json'],
        ['table.csv', 'csv'],
        ['.env.local', 'env'],
        ['icon.svg', 'svg'],
        ['doc.pdf', 'pdf'],
        ['app.js', 'none'],
      ];
      for (const [relPath, expectedKind] of previewExpectations) {
        const resJson = await (
          await fetch(
            `${base}/api/files/content?repoPath=${encodeURIComponent(filesRepoDir)}&path=${encodeURIComponent(relPath)}`,
            { headers },
          )
        ).json();
        assert.equal(
          resJson.previewKind,
          expectedKind,
          `Expected ${relPath} previewKind=${expectedKind}`,
        );
      }

      // Binary detection
      const binJson = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(filesRepoDir)}&path=bin.dat`,
          { headers },
        )
      ).json();
      assert.equal(binJson.isBinary, true);
      assert.equal(binJson.content, null);

      // HTML preview injects line numbers, <base>, and picker script
      const previewRes = await fetch(
        `${base}/api/files/preview?repoPath=${encodeURIComponent(filesRepoDir)}&path=${encodeURIComponent('pages/index.html')}&token=${token}`,
      );
      assert.equal(previewRes.status, 200);
      const previewHtml = await previewRes.text();
      assert.match(
        previewHtml,
        /<button id="save" data-ag-line="5" data-ag-end-line="5">저장<\/button>/,
      );
      const baseMatch = previewHtml.match(/<base href="([^"]+)"/);
      assert.ok(baseMatch);
      assert.match(baseMatch[1], /^\/api\/files\/raw\//);

      // Relative CSS resolved from <base href> loads with embedded raw asset key (no token header needed)
      const cssRes = await fetch(`${base}${baseMatch[1]}css/site.css`);
      assert.equal(cssRes.status, 200);
      assert.match(await cssRes.text(), /color: #111/);

      // Non-HTML preview returns 400
      const nonHtmlPreview = await fetch(
        `${base}/api/files/preview?repoPath=${encodeURIComponent(filesRepoDir)}&path=app.js`,
        { headers },
      );
      assert.equal(nonHtmlPreview.status, 400);

      // Path traversal & symlink escape blocked (403)
      const traversalRes = await fetch(
        `${base}/api/files/content?repoPath=${encodeURIComponent(filesRepoDir)}&path=${encodeURIComponent('../etc/passwd')}`,
        { headers },
      );
      assert.equal(traversalRes.status, 403);

      const symlinkRes = await fetch(
        `${base}/api/files/content?repoPath=${encodeURIComponent(filesRepoDir)}&path=escape-link.txt`,
        { headers },
      );
      assert.ok(symlinkRes.status === 403 || symlinkRes.status === 404);

      // Memo persistence (GET default, PUT update, GET persisted, invalid id rejected)
      const defaultMemoJson = await (await fetch(`${base}/api/memos`, { headers })).json();
      assert.equal(defaultMemoJson.activeId, 'memo-1');
      assert.equal(defaultMemoJson.notes.length, 1);

      const putMemoRes = await fetch(`${base}/api/memos`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activeId: 'memo-2',
          notes: [
            { id: 'memo-1', title: '메모 1', content: 'first', updatedAt: '2026-11-22T00:00:00Z' },
            {
              id: 'memo-2',
              title: 'JSON 체크',
              content: '{"a":1}',
              updatedAt: '2026-11-22T00:01:00Z',
            },
          ],
        }),
      });
      assert.equal(putMemoRes.status, 200);

      const savedMemoJson = await (await fetch(`${base}/api/memos`, { headers })).json();
      assert.equal(savedMemoJson.activeId, 'memo-2');
      assert.equal(savedMemoJson.notes.length, 2);
      assert.equal(savedMemoJson.notes[1].content, '{"a":1}');

      const badMemoRes = await fetch(`${base}/api/memos`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activeId: 'bad/id',
          notes: [{ id: '../escape', title: 'x', content: 'y' }],
        }),
      });
      assert.equal(badMemoRes.status, 400);
    } finally {
      await filesServer.stop();
      rmSync(filesDataDir, { recursive: true, force: true });
      rmSync(filesRepoDir, { recursive: true, force: true });
      rmSync(outsideFile, { force: true });
    }
  });

  it('supports lazy 1-depth directory loading, root visibility over 3,000+ entries, and BFS /api/files/search', async () => {
    const lazyDataDir = mkdtempSync(join(tmpdir(), 'sidecar-lazy-data-'));
    const lazyRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-lazy-repo-')));

    mkdirSync(join(lazyRepoDir, 'aaa-heavy'), { recursive: true });
    for (let i = 0; i < 3500; i += 1) {
      writeFileSync(join(lazyRepoDir, 'aaa-heavy', `heavy-${String(i).padStart(4, '0')}.txt`), '');
    }
    mkdirSync(join(lazyRepoDir, 'unchanged-dir', 'deep', 'nested'), { recursive: true });
    writeFileSync(
      join(lazyRepoDir, 'unchanged-dir', 'deep', 'nested', 'target-note.md'),
      '# Nested\n',
    );
    mkdirSync(join(lazyRepoDir, 'pages', 'sub'), { recursive: true });
    writeFileSync(join(lazyRepoDir, 'pages', 'sub', 'page.html'), '<h1>Hi</h1>\n');
    mkdirSync(join(lazyRepoDir, 'zzz-visible'), { recursive: true });
    writeFileSync(join(lazyRepoDir, 'zzz-visible', 'readme.txt'), 'visible\n');
    mkdirSync(join(lazyRepoDir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(lazyRepoDir, 'node_modules', 'pkg', 'pkg-file.js'), 'export default 1;\n');

    const lazyServer = createSidecarServer({
      port: 0,
      token,
      dataDir: lazyDataDir,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: lazyRepoDir,
          branch: 'main',
          headSha: 'abc1234',
          shortSha: 'abc1234',
          isMerge: false,
          dirtyCount: 2,
          remoteSlug: null,
        }),
        getWorkingTreeStatus: async () => ({
          files: [
            {
              path: 'pages/sub/page.html',
              oldPath: null,
              status: 'M',
              staged: false,
              unstaged: true,
              additions: 1,
              deletions: 0,
            },
            {
              path: 'gone-dir/deleted-note.txt',
              oldPath: null,
              status: 'D',
              staged: false,
              unstaged: true,
              additions: 0,
              deletions: 1,
            },
          ],
        }),
      },
      github: {},
    });

    const { port: lazyPort } = await lazyServer.start();
    const base = `http://127.0.0.1:${lazyPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      // Root tree shows all root dirs including zzz-visible despite >3000 files inside aaa-heavy
      const rootRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}`,
        { headers },
      );
      assert.equal(rootRes.status, 200);
      const rootJson = await rootRes.json();
      assert.equal(rootJson.truncated, false);
      const rootNames = rootJson.tree.map((n) => n.name);
      assert.ok(rootNames.includes('aaa-heavy'));
      assert.ok(rootNames.includes('unchanged-dir'));
      assert.ok(rootNames.includes('pages'));
      assert.ok(rootNames.includes('zzz-visible'));
      assert.ok(rootNames.includes('gone-dir'));

      const heavyNode = rootJson.tree.find((n) => n.name === 'aaa-heavy');
      assert.equal(heavyNode?.childrenLoaded, false);
      assert.equal(heavyNode?.children, undefined);

      const unchangedNode = rootJson.tree.find((n) => n.name === 'unchanged-dir');
      assert.equal(unchangedNode?.childrenLoaded, false);
      assert.equal(unchangedNode?.children, undefined);

      // Changed directories are pre-loaded so auto-expand works without extra round-trips
      const pagesNode = rootJson.tree.find((n) => n.name === 'pages');
      assert.equal(pagesNode?.changedCount, 1);
      assert.equal(pagesNode?.childrenLoaded, true);
      const subNode = pagesNode?.children?.find((n) => n.name === 'sub');
      assert.equal(subNode?.childrenLoaded, true);
      assert.equal(subNode?.children?.[0]?.name, 'page.html');

      const goneNode = rootJson.tree.find((n) => n.name === 'gone-dir');
      assert.equal(goneNode?.changedCount, 1);
      assert.equal(goneNode?.childrenLoaded, true);
      assert.equal(goneNode?.children?.[0]?.name, 'deleted-note.txt');
      assert.equal(goneNode?.children?.[0]?.status, 'D');

      // Lazy directory fetch by dir param
      const dirRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}&dir=${encodeURIComponent('unchanged-dir')}`,
        { headers },
      );
      assert.equal(dirRes.status, 200);
      const dirJson = await dirRes.json();
      assert.equal(dirJson.dir, 'unchanged-dir');
      assert.equal(dirJson.truncated, false);
      assert.equal(dirJson.entries.length, 1);
      assert.equal(dirJson.entries[0].name, 'deep');
      assert.equal(dirJson.entries[0].childrenLoaded, false);

      const deepRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}&dir=${encodeURIComponent('unchanged-dir/deep/nested')}`,
        { headers },
      );
      assert.equal(deepRes.status, 200);
      const deepJson = await deepRes.json();
      assert.equal(deepJson.entries[0]?.name, 'target-note.md');

      // Security & error handling on dir param
      const traversalDirRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}&dir=${encodeURIComponent('../outside')}`,
        { headers },
      );
      assert.equal(traversalDirRes.status, 403);

      const absDirRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}&dir=${encodeURIComponent('/etc')}`,
        { headers },
      );
      assert.equal(absDirRes.status, 403);

      const missingDirRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(lazyRepoDir)}&dir=nonexistent`,
        { headers },
      );
      assert.equal(missingDirRes.status, 404);

      // Server-side BFS search finds deep files, root folders, and deleted files
      const deepSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=target-note`,
          { headers },
        )
      ).json();
      assert.equal(deepSearch.truncated, false);
      assert.deepEqual(
        deepSearch.results.map((r) => ({ path: r.path, type: r.type })),
        [{ path: 'unchanged-dir/deep/nested/target-note.md', type: 'file' }],
      );

      const zzzSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=zzz-visible&limit=2`,
          { headers },
        )
      ).json();
      assert.equal(zzzSearch.truncated, false);
      assert.deepEqual(
        zzzSearch.results.map((r) => ({ path: r.path, type: r.type })),
        [
          { path: 'zzz-visible', type: 'dir' },
          { path: 'zzz-visible/readme.txt', type: 'file' },
        ],
      );

      const deletedSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=deleted-note`,
          { headers },
        )
      ).json();
      assert.equal(deletedSearch.results.length, 1);
      assert.equal(deletedSearch.results[0].path, 'gone-dir/deleted-note.txt');
      assert.equal(deletedSearch.results[0].status, 'D');

      // includeIgnored gating in search
      const ignoredOffSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=pkg-file`,
          { headers },
        )
      ).json();
      assert.equal(ignoredOffSearch.results.length, 0);

      const ignoredOnSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=pkg-file&includeIgnored=1`,
          { headers },
        )
      ).json();
      assert.equal(ignoredOnSearch.results.length, 1);
      assert.equal(ignoredOnSearch.results[0].path, 'node_modules/pkg/pkg-file.js');

      // limit & truncated flag
      const limitedSearch = await (
        await fetch(
          `${base}/api/files/search?repoPath=${encodeURIComponent(lazyRepoDir)}&q=heavy-&limit=5`,
          { headers },
        )
      ).json();
      assert.equal(limitedSearch.results.length, 5);
      assert.equal(limitedSearch.truncated, true);
    } finally {
      await lazyServer.stop();
      rmSync(lazyDataDir, { recursive: true, force: true });
      rmSync(lazyRepoDir, { recursive: true, force: true });
    }
  });

  it('saves edited files via PUT /api/files/content with conflict detection and guards', async () => {
    const editDataDir = mkdtempSync(join(tmpdir(), 'sidecar-edit-data-'));
    const editRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-edit-repo-')));
    mkdirSync(join(editRepoDir, '.git'), { recursive: true });
    writeFileSync(join(editRepoDir, '.git', 'config'), '[core]\n');
    writeFileSync(join(editRepoDir, 'app.js'), 'const a = 1;\n');
    writeFileSync(join(editRepoDir, 'crlf.txt'), 'one\r\ntwo\r\n');
    writeFileSync(join(editRepoDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    writeFileSync(join(editRepoDir, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin-1

    const editServer = createSidecarServer({
      port: 0,
      token,
      dataDir: editDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: editRepoDir,
          branch: 'main',
          dirtyCount: 0,
        }),
        getWorkingTreeStatus: async () => ({ files: [] }),
        getFileDiff: async () => '',
      },
      github: {},
    });
    const { port: editPort } = await editServer.start();
    const base = `http://127.0.0.1:${editPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };
    const read = async (path) =>
      (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(editRepoDir)}&path=${encodeURIComponent(path)}`,
          { headers },
        )
      ).json();
    const save = (body) =>
      fetch(`${base}/api/files/content`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ repoPath: editRepoDir, ...body }),
      });

    try {
      // Read exposes a version hash and whether the file can be edited safely
      const app = await read('app.js');
      assert.equal(app.editable, true);
      assert.match(app.contentHash, /^[0-9a-f]{64}$/);
      assert.equal((await read('latin1.txt')).editable, false);

      // Save with the current hash writes the file and returns the new hash
      const ok = await save({
        path: 'app.js',
        content: 'const a = 2;\n',
        baseHash: app.contentHash,
      });
      assert.equal(ok.status, 200);
      const okJson = await ok.json();
      assert.equal(readFileSync(join(editRepoDir, 'app.js'), 'utf8'), 'const a = 2;\n');
      assert.equal(okJson.contentHash, (await read('app.js')).contentHash);

      // A stale hash is refused (file changed elsewhere) and leaves the file untouched
      const stale = await save({ path: 'app.js', content: 'mine\n', baseHash: app.contentHash });
      assert.equal(stale.status, 409);
      const staleJson = await stale.json();
      assert.equal(staleJson.conflict, true);
      assert.equal(staleJson.currentHash, okJson.contentHash);
      assert.equal(readFileSync(join(editRepoDir, 'app.js'), 'utf8'), 'const a = 2;\n');

      // force overwrites anyway
      const forced = await save({
        path: 'app.js',
        content: 'mine\n',
        baseHash: 'stale',
        force: true,
      });
      assert.equal(forced.status, 200);
      assert.equal(readFileSync(join(editRepoDir, 'app.js'), 'utf8'), 'mine\n');

      // Bytes are written exactly as sent (CRLF preserved)
      const crlf = await read('crlf.txt');
      assert.equal(
        (await save({ path: 'crlf.txt', content: 'one\r\nTWO\r\n', baseHash: crlf.contentHash }))
          .status,
        200,
      );
      assert.equal(readFileSync(join(editRepoDir, 'crlf.txt'), 'utf8'), 'one\r\nTWO\r\n');

      // Guards: traversal, .git, binary, non-UTF-8, missing file, non-string content
      assert.equal((await save({ path: '../escape.txt', content: 'x', force: true })).status, 403);
      assert.equal((await save({ path: '.git/config', content: 'x', force: true })).status, 403);
      assert.equal((await save({ path: 'bin.dat', content: 'x', force: true })).status, 400);
      assert.equal((await save({ path: 'latin1.txt', content: 'x', force: true })).status, 400);
      assert.equal((await save({ path: 'nope.txt', content: 'x', force: true })).status, 404);
      assert.equal((await save({ path: 'app.js', content: 42, force: true })).status, 400);
      assert.deepEqual(readFileSync(join(editRepoDir, 'bin.dat')), Buffer.from([0x00, 0x01, 0x02]));
      assert.equal(readFileSync(join(editRepoDir, '.git', 'config'), 'utf8'), '[core]\n');
    } finally {
      await editServer.stop();
      rmSync(editRepoDir, { recursive: true, force: true });
      rmSync(editDataDir, { recursive: true, force: true });
    }
  });

  it('compares two files via GET /api/files/compare with size, binary and path guards', async () => {
    const cmpDataDir = mkdtempSync(join(tmpdir(), 'sidecar-compare-data-'));
    const cmpRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-compare-repo-')));
    mkdirSync(join(cmpRepoDir, 'src'));
    writeFileSync(join(cmpRepoDir, 'src', 'a.js'), 'const a = 1;\n');
    writeFileSync(join(cmpRepoDir, 'b.js'), 'const a = 2;\n');
    writeFileSync(join(cmpRepoDir, 'a-copy.js'), 'const a = 1;\n');
    writeFileSync(join(cmpRepoDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    writeFileSync(join(cmpRepoDir, 'big.txt'), 'x'.repeat(1024 * 1024 + 1));

    const compareCalls = [];
    const cmpServer = createSidecarServer({
      port: 0,
      token,
      dataDir: cmpDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({ isGitRepo: false, repoPath: cmpRepoDir }),
        getWorkingTreeStatus: async () => ({ files: [] }),
        compareFiles: async (cwd, left, right) => {
          compareCalls.push([cwd, left, right]);
          return `diff --git a/${left} b/${right}\n-const a = 1;\n+const a = 2;`;
        },
      },
      github: {},
    });
    const { port: cmpPort } = await cmpServer.start();
    const compare = async (left, right) => {
      const qs = new URLSearchParams({ repoPath: cmpRepoDir, left, right });
      const res = await fetch(`http://127.0.0.1:${cmpPort}/api/files/compare?${qs}`, {
        headers: { 'X-Sidecar-Token': token },
      });
      return { status: res.status, body: await res.json() };
    };

    try {
      const diffed = await compare('src/a.js', 'b.js');
      assert.equal(diffed.status, 200);
      assert.equal(diffed.body.left, 'src/a.js');
      assert.equal(diffed.body.right, 'b.js');
      assert.equal(diffed.body.identical, false);
      assert.match(diffed.body.diff, /^\+const a = 2;$/m);
      assert.deepEqual(compareCalls, [[cmpRepoDir, 'src/a.js', 'b.js']]);

      // Identical, binary and oversized files are answered without running git.
      const same = await compare('src/a.js', 'a-copy.js');
      assert.equal(same.body.identical, true);
      assert.equal(same.body.diff, '');
      assert.equal((await compare('src/a.js', 'bin.dat')).body.isBinary, true);
      assert.equal((await compare('big.txt', 'b.js')).body.tooLarge, true);
      assert.equal(compareCalls.length, 1);

      assert.equal((await compare('../etc/passwd', 'b.js')).status, 403);
      assert.equal((await compare('b.js', 'nope.js')).status, 404);
      assert.equal((await compare('src', 'b.js')).status, 400);
      assert.equal((await compare('', 'b.js')).status, 400);
    } finally {
      await cmpServer.stop();
      rmSync(cmpRepoDir, { recursive: true, force: true });
      rmSync(cmpDataDir, { recursive: true, force: true });
    }
  });

  it('creates files and folders via POST /api/files/create without overwriting or escaping', async () => {
    const mkDataDir = mkdtempSync(join(tmpdir(), 'sidecar-create-data-'));
    const mkRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-create-repo-')));
    const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-create-outside-')));
    mkdirSync(join(mkRepoDir, '.git'), { recursive: true });
    writeFileSync(join(mkRepoDir, 'existing.txt'), 'keep me\n');
    symlinkSync(outsideDir, join(mkRepoDir, 'linked'));

    const mkServer = createSidecarServer({
      port: 0,
      token,
      dataDir: mkDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: mkRepoDir,
          branch: 'main',
          dirtyCount: 0,
        }),
        getWorkingTreeStatus: async () => ({ files: [] }),
      },
      github: {},
    });
    const { port: mkPort } = await mkServer.start();
    const create = (body) =>
      fetch(`http://127.0.0.1:${mkPort}/api/files/create`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath: mkRepoDir, ...body }),
      });

    try {
      const file = await create({ path: 'src/deep/new.ts', type: 'file' });
      assert.equal(file.status, 200);
      assert.deepEqual(await file.json(), { ok: true, path: 'src/deep/new.ts', type: 'file' });
      assert.equal(readFileSync(join(mkRepoDir, 'src/deep/new.ts'), 'utf8'), '');

      const dir = await create({ path: 'docs/notes/', type: 'dir' });
      assert.equal(dir.status, 200);
      assert.equal((await dir.json()).path, 'docs/notes');
      assert.deepEqual(readdirSync(join(mkRepoDir, 'docs')), ['notes']);

      // Existing names are refused and left alone
      const dup = await create({ path: 'existing.txt', type: 'file' });
      assert.equal(dup.status, 409);
      assert.equal((await dup.json()).exists, true);
      assert.equal(readFileSync(join(mkRepoDir, 'existing.txt'), 'utf8'), 'keep me\n');
      assert.equal((await create({ path: 'docs/notes', type: 'dir' })).status, 409);

      // Guards: bad type, traversal, absolute, .git, under a file, through a symlink out of the workspace
      assert.equal((await create({ path: 'x.txt', type: 'link' })).status, 400);
      assert.equal((await create({ path: '../escape.txt', type: 'file' })).status, 403);
      assert.equal((await create({ path: '/tmp/abs.txt', type: 'file' })).status, 403);
      assert.equal((await create({ path: '.git/hooks/evil', type: 'file' })).status, 403);
      assert.equal((await create({ path: 'existing.txt/child.txt', type: 'file' })).status, 400);
      assert.equal((await create({ path: 'linked/out.txt', type: 'file' })).status, 403);
      assert.deepEqual(readdirSync(outsideDir), []);
    } finally {
      await mkServer.stop();
      rmSync(mkRepoDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      rmSync(mkDataDir, { recursive: true, force: true });
    }
  });

  it('serves /api/git/branch-changes and diffs a file against diffBase', async () => {
    const brDataDir = mkdtempSync(join(tmpdir(), 'sidecar-branch-data-'));
    const brRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-branch-repo-')));
    mkdirSync(join(brRepoDir, '.git'), { recursive: true });
    writeFileSync(join(brRepoDir, 'feature.ts'), 'export const x = 1;\n');
    const mergeBase = 'abc1234def5678abc1234def5678abc1234def56';
    const diffCalls = [];

    const brServer = createSidecarServer({
      port: 0,
      token,
      dataDir: brDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: brRepoDir,
          branch: 'feat/x',
          dirtyCount: 0,
        }),
        getWorkingTreeStatus: async () => ({ files: [] }),
        getBranchChanges: async () => ({
          baseRef: 'origin/main',
          mergeBase,
          branch: 'feat/x',
          commitCount: 2,
          files: [
            {
              path: 'feature.ts',
              oldPath: null,
              status: 'A',
              staged: false,
              unstaged: false,
              additions: 1,
              deletions: 0,
            },
          ],
        }),
        getFileDiff: async (_repo, rel, opts = {}) => {
          diffCalls.push({ rel, base: opts.base ?? null });
          return opts.base ? `+++ b/${rel}\n+export const x = 1;` : '';
        },
      },
      github: {},
    });
    const { port: brPort } = await brServer.start();
    const base = `http://127.0.0.1:${brPort}`;
    const headers = { 'X-Sidecar-Token': token };
    const repoQs = `repoPath=${encodeURIComponent(brRepoDir)}`;

    try {
      const res = await fetch(`${base}/api/git/branch-changes?${repoQs}`, { headers });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.bases, [
        { subRepo: null, baseRef: 'origin/main', mergeBase, branch: 'feat/x', commitCount: 2 },
      ]);
      assert.equal(body.files.length, 1);
      assert.equal(body.files[0].path, 'feature.ts');
      assert.equal(body.files[0].diffBase, mergeBase);

      // A committed-only file (clean in the working tree) still gets its branch diff.
      const withBase = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=feature.ts&diffBase=${mergeBase}`, {
          headers,
        })
      ).json();
      assert.match(withBase.diff, /export const x = 1/);
      assert.deepEqual(diffCalls.at(-1), { rel: 'feature.ts', base: mergeBase });

      const withoutBase = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=feature.ts`, { headers })
      ).json();
      assert.equal(withoutBase.diff, '');

      const bad = await fetch(
        `${base}/api/files/content?${repoQs}&path=feature.ts&diffBase=HEAD~1`,
        { headers },
      );
      assert.equal(bad.status, 400);
    } finally {
      await brServer.stop();
      rmSync(brRepoDir, { recursive: true, force: true });
      rmSync(brDataDir, { recursive: true, force: true });
    }
  });

  it('serves /api/usage with only the active session', async () => {
    const usageAppDir = mkdtempSync(join(tmpdir(), 'sidecar-usage-app-'));
    const usageDataDir = mkdtempSync(join(tmpdir(), 'sidecar-usage-data-'));
    const fakeNow = Date.parse('2026-11-22T01:00:00Z');

    const usageServer = createSidecarServer({
      port: 0,
      token,
      dataDir: usageDataDir,
      appDataDir: usageAppDir,
      now: () => fakeNow,
      git: { resolveGitRepo: async () => ({ isGitRepo: false, repoPath: null }) },
      github: {},
    });

    const { port: usagePort } = await usageServer.start();
    const base = `http://127.0.0.1:${usagePort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      const res = await fetch(`${base}/api/usage?conversationId=conv-http-1`, { headers });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.deepEqual(Object.keys(json), ['activeSession']);
      assert.equal(json.activeSession.conversationId, 'conv-http-1');
      assert.equal(json.activeSession.source, 'explicit');

      const emptyRes = await fetch(`${base}/api/usage`, { headers });
      assert.equal(emptyRes.status, 200);
      assert.equal((await emptyRes.json()).activeSession, null);
    } finally {
      await usageServer.stop();
      rmSync(usageAppDir, { recursive: true, force: true });
      rmSync(usageDataDir, { recursive: true, force: true });
    }
  });

  it('serves auto/workspace/pinned session tracking from sessions.json in /api/usage and /api/workspaces', async () => {
    const sessAppDir = mkdtempSync(join(tmpdir(), 'sidecar-sess-app-'));
    const sessDataDir = mkdtempSync(join(tmpdir(), 'sidecar-sess-data-'));
    const wsOne = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-ws-one-')));
    const wsTwo = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-ws-two-')));
    const fakeNow = Date.parse('2026-11-25T10:00:00Z');

    const transcript1 = join(
      sessAppDir,
      'brain',
      'conv-one',
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    const transcript2 = join(
      sessAppDir,
      'brain',
      'conv-two',
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    mkdirSync(join(sessAppDir, 'brain', 'conv-one', '.system_generated', 'logs'), {
      recursive: true,
    });
    mkdirSync(join(sessAppDir, 'brain', 'conv-two', '.system_generated', 'logs'), {
      recursive: true,
    });
    writeFileSync(
      transcript1,
      `${JSON.stringify({
        step_index: 1,
        model: 'gemini-4-neon-high',
        input_tokens: 2_000,
        cache_read_tokens: 18_000,
        output_tokens: 500,
      })}\n`,
    );
    writeFileSync(
      transcript2,
      `${JSON.stringify({
        step_index: 1,
        model: 'claude-sonnet-5-5-medium',
        input_tokens: 5_000,
        cache_read_tokens: 45_000,
        output_tokens: 1_000,
      })}\n`,
    );

    recordHookSessionEvent(
      {
        conversationId: 'conv-one',
        workspacePaths: [wsOne],
        transcriptPath: transcript1,
        lastUserInput: 'Workspace one task',
        hookEventName: 'PreInvocation',
      },
      { dataDir: sessDataDir, now: () => fakeNow - 10_000 },
    );
    recordHookSessionEvent(
      {
        conversationId: 'conv-two',
        workspacePaths: [wsTwo],
        transcriptPath: transcript2,
        lastUserInput: 'Workspace two task',
        hookEventName: 'PreInvocation',
      },
      { dataDir: sessDataDir, now: () => fakeNow - 2_000 },
    );

    const sessServer = createSidecarServer({
      port: 0,
      token,
      dataDir: sessDataDir,
      appDataDir: sessAppDir,
      now: () => fakeNow,
      git: { resolveGitRepo: async () => ({ isGitRepo: false, repoPath: null }) },
      github: {},
    });

    const { port: sessPort } = await sessServer.start();
    const base = `http://127.0.0.1:${sessPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      // mode=auto picks latest tracked session (conv-two)
      const autoJson = await (await fetch(`${base}/api/usage?mode=auto`, { headers })).json();
      assert.equal(autoJson.activeSession.conversationId, 'conv-two');
      assert.equal(autoJson.activeSession.primaryWorkspace, wsTwo);
      assert.equal(autoJson.activeSession.source, 'hook-latest');

      // mode=workspace&repoPath=wsOne resolves wsOne's session (conv-one)
      const wsJson = await (
        await fetch(`${base}/api/usage?mode=workspace&repoPath=${encodeURIComponent(wsOne)}`, {
          headers,
        })
      ).json();
      assert.equal(wsJson.activeSession.conversationId, 'conv-one');
      assert.equal(wsJson.activeSession.source, 'workspace-match');

      // GET /api/workspaces includes tracked session workspaces
      const wsListJson = await (await fetch(`${base}/api/workspaces`, { headers })).json();
      const wsPaths = wsListJson.workspaces.map((w) => w.repoPath);
      assert.ok(wsPaths.includes(wsOne));
      assert.ok(wsPaths.includes(wsTwo));
    } finally {
      await sessServer.stop();
      rmSync(sessAppDir, { recursive: true, force: true });
      rmSync(sessDataDir, { recursive: true, force: true });
      rmSync(wsOne, { recursive: true, force: true });
      rmSync(wsTwo, { recursive: true, force: true });
    }
  });

  it('excludes Antigravity conversation folders and supports DELETE /api/workspace for active and inactive workspaces', async () => {
    const wsAppDir = mkdtempSync(join(tmpdir(), 'sidecar-wsdel-app-'));
    const wsDataDir = mkdtempSync(join(tmpdir(), 'sidecar-wsdel-data-'));
    const wsOne = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-wsdel-one-')));
    const wsTwo = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-wsdel-two-')));
    const brainScratch = join(wsAppDir, 'brain', 'conv-scratch-x', 'scratch');
    mkdirSync(brainScratch, { recursive: true });
    const fakeNow = Date.parse('2026-12-21T12:00:00Z');

    // Seed legacy brain/*/scratch entries in active_context, recent_workspaces, and sessions
    writeFileSync(
      join(wsDataDir, 'active_context.json'),
      JSON.stringify({
        repoPath: brainScratch,
        remoteSlug: null,
        updatedAt: new Date(fakeNow).toISOString(),
      }),
    );
    writeFileSync(
      join(wsDataDir, 'recent_workspaces.json'),
      JSON.stringify({
        workspaces: [
          { repoPath: brainScratch, remoteSlug: null, updatedAt: new Date(fakeNow).toISOString() },
          {
            repoPath: wsOne,
            remoteSlug: 'owner/one',
            updatedAt: new Date(fakeNow - 1000).toISOString(),
          },
          {
            repoPath: wsTwo,
            remoteSlug: 'owner/two',
            updatedAt: new Date(fakeNow - 2000).toISOString(),
          },
        ],
      }),
    );
    writeFileSync(
      join(wsDataDir, 'sessions.json'),
      JSON.stringify({
        schemaVersion: 1,
        latestConversationId: 'conv-scratch-x',
        updatedAt: new Date(fakeNow).toISOString(),
        sessions: {
          'conv-scratch-x': {
            conversationId: 'conv-scratch-x',
            workspacePaths: [brainScratch],
            primaryWorkspace: brainScratch,
            updatedAt: new Date(fakeNow).toISOString(),
          },
          'conv-one': {
            conversationId: 'conv-one',
            workspacePaths: [wsOne],
            primaryWorkspace: wsOne,
            updatedAt: new Date(fakeNow - 1000).toISOString(),
          },
          'conv-two': {
            conversationId: 'conv-two',
            workspacePaths: [wsTwo],
            primaryWorkspace: wsTwo,
            updatedAt: new Date(fakeNow - 2000).toISOString(),
          },
        },
      }),
    );

    const wsServer = createSidecarServer({
      port: 0,
      token,
      dataDir: wsDataDir,
      appDataDir: wsAppDir,
      watchGit: false,
      now: () => fakeNow,
      git: {
        resolveGitRepo: async (p) => ({
          isGitRepo: false,
          repoPath: p,
          remoteSlug: p === wsOne ? 'owner/one' : p === wsTwo ? 'owner/two' : null,
        }),
      },
      github: {},
    });

    const { port: wsPort } = await wsServer.start();
    const base = `http://127.0.0.1:${wsPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      // GET /api/workspaces hides legacy brain/*/scratch and clears activeRepoPath
      const initialList = await (await fetch(`${base}/api/workspaces`, { headers })).json();
      assert.equal(initialList.activeRepoPath, null);
      assert.deepEqual(
        initialList.workspaces.map((w) => w.repoPath),
        [wsOne, wsTwo],
      );

      // GET /api/state ignores legacy brain/*/scratch active_context fallback
      const initialState = await (await fetch(`${base}/api/state`, { headers })).json();
      assert.equal(initialState.git.repoPath, null);

      // POST /api/workspace rejects Antigravity conversation folder
      const rejectRes = await fetch(`${base}/api/workspace`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: brainScratch }),
      });
      assert.equal(rejectRes.status, 400);

      // Open wsOne as active workspace
      const openOneRes = await fetch(`${base}/api/workspace`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: wsOne }),
      });
      assert.equal(openOneRes.status, 200);

      // DELETE /api/workspace without repoPath returns 400
      const badDeleteRes = await fetch(`${base}/api/workspace`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(badDeleteRes.status, 400);

      // Delete inactive workspace wsTwo
      const delTwoRes = await fetch(`${base}/api/workspace`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ repoPath: wsTwo }),
      });
      assert.equal(delTwoRes.status, 200);
      const delTwoJson = await delTwoRes.json();
      assert.equal(delTwoJson.ok, true);
      assert.equal(delTwoJson.wasActive, false);
      assert.equal(delTwoJson.activeRepoPath, wsOne);
      assert.deepEqual(
        delTwoJson.workspaces.map((w) => w.repoPath),
        [wsOne],
      );

      // Re-query confirms wsTwo does not resurrect from sessions.json or recent_workspaces.json
      const afterDelTwo = await (await fetch(`${base}/api/workspaces`, { headers })).json();
      assert.deepEqual(
        afterDelTwo.workspaces.map((w) => w.repoPath),
        [wsOne],
      );

      // Delete currently active workspace wsOne
      const delOneRes = await fetch(`${base}/api/workspace`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ repoPath: wsOne }),
      });
      assert.equal(delOneRes.status, 200);
      const delOneJson = await delOneRes.json();
      assert.equal(delOneJson.ok, true);
      assert.equal(delOneJson.wasActive, true);
      assert.equal(delOneJson.activeRepoPath, null);
      assert.deepEqual(delOneJson.workspaces, []);

      // Verify state files on disk are cleaned
      const afterList = await (await fetch(`${base}/api/workspaces`, { headers })).json();
      assert.equal(afterList.activeRepoPath, null);
      assert.deepEqual(afterList.workspaces, []);
      const sessionsAfter = JSON.parse(readFileSync(join(wsDataDir, 'sessions.json'), 'utf-8'));
      assert.deepEqual(Object.keys(sessionsAfter.sessions), []);
      assert.equal(sessionsAfter.latestConversationId, null);
    } finally {
      await wsServer.stop();
      rmSync(wsAppDir, { recursive: true, force: true });
      rmSync(wsDataDir, { recursive: true, force: true });
      rmSync(wsOne, { recursive: true, force: true });
      rmSync(wsTwo, { recursive: true, force: true });
    }
  });

  it('opens browser-recognizable files via POST /api/files/open-external and rejects invalid files', async () => {
    const extDataDir = mkdtempSync(join(tmpdir(), 'sidecar-ext-data-'));
    const extRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-ext-repo-')));
    const openedUrls = [];

    mkdirSync(join(extRepoDir, 'docs'), { recursive: true });
    writeFileSync(join(extRepoDir, 'docs', 'index.html'), '<h1>Hello</h1>\n');
    writeFileSync(join(extRepoDir, 'docs', 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(extRepoDir, 'docs', 'guide.pdf'), Buffer.from('%PDF-1.4\n'));
    writeFileSync(join(extRepoDir, 'app.js'), 'console.log(1);\n');
    writeFileSync(join(extRepoDir, 'notes.txt'), 'plain\n');
    writeFileSync(join(extRepoDir, 'data.json'), '{"a":1}\n');

    const extServer = createSidecarServer({
      port: 0,
      token,
      dataDir: extDataDir,
      watchGit: false,
      openExternal: async (targetUrl) => {
        openedUrls.push(targetUrl);
      },
      git: {
        resolveGitRepo: async () => ({ isGitRepo: false, repoPath: extRepoDir }),
      },
      github: {},
    });

    const { port: extPort } = await extServer.start();
    const base = `http://127.0.0.1:${extPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      for (const relPath of ['docs/index.html', 'docs/shot.png', 'docs/guide.pdf']) {
        const res = await fetch(`${base}/api/files/open-external`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ repoPath: extRepoDir, path: relPath }),
        });
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.equal(json.ok, true);
        assert.ok(json.url.startsWith(`http://127.0.0.1:${extPort}/api/files/raw/`));
        assert.ok(json.url.endsWith(`/${relPath}`));
      }
      assert.equal(openedUrls.length, 3);

      // Disallowed text/code/json extensions return 400
      for (const disallowed of ['app.js', 'notes.txt', 'data.json']) {
        const res = await fetch(`${base}/api/files/open-external`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ repoPath: extRepoDir, path: disallowed }),
        });
        assert.equal(res.status, 400);
      }

      // Directory returns 400
      const dirRes = await fetch(`${base}/api/files/open-external`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: extRepoDir, path: 'docs' }),
      });
      assert.equal(dirRes.status, 400);

      // Path traversal returns 403
      const travRes = await fetch(`${base}/api/files/open-external`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: extRepoDir, path: '../etc/passwd' }),
      });
      assert.equal(travRes.status, 403);

      // Missing file returns 404
      const missingRes = await fetch(`${base}/api/files/open-external`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: extRepoDir, path: 'docs/missing.html' }),
      });
      assert.equal(missingRes.status, 404);
    } finally {
      await extServer.stop();
      rmSync(extDataDir, { recursive: true, force: true });
      rmSync(extRepoDir, { recursive: true, force: true });
    }
  });

  it('bumps issuesRev on issue mutations and collapses multi-issue bursts in /api/sync', async () => {
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    const s0 = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
        { headers },
      )
    ).json();

    const createRes = await fetch(`${base}/api/issues`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, title: 'Sync invalidated test' }),
    });
    assert.equal(createRes.status, 201);

    const s1 = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${s0.gitRev}&sinceIssuesRev=${s0.issuesRev}`,
        { headers },
      )
    ).json();
    assert.equal(s1.changed.issues, true);
    assert.equal(s1.issuesInvalidated?.issueNumber, 2);

    const closeRes = await fetch(`${base}/api/issues/close`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, number: 1 }),
    });
    assert.equal(closeRes.status, 200);

    const s2 = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${s1.gitRev}&sinceIssuesRev=${s1.issuesRev}`,
        { headers },
      )
    ).json();
    assert.equal(s2.changed.issues, true);
    assert.equal(s2.issuesInvalidated?.issueNumber, 1);

    // Two distinct issues mutated before the next poll: issueNumber collapses to null
    const closeAgainRes = await fetch(`${base}/api/issues/close`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, number: 1 }),
    });
    assert.equal(closeAgainRes.status, 200);
    const commentRes = await fetch(`${base}/api/issues/comment`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoPath: repoDir, number: 2, body: 'hi' }),
    });
    assert.equal(commentRes.status, 200);
    const s3 = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${s2.gitRev}&sinceIssuesRev=${s2.issuesRev}`,
        { headers },
      )
    ).json();
    assert.equal(s3.changed.issues, true);
    assert.equal(s3.issuesInvalidated?.issueNumber, null);
  });

  it('watches real git repo for commits and branch switches and surfaces refsChanged via /api/sync', async () => {
    const watchDataDir = mkdtempSync(join(tmpdir(), 'sidecar-watch-data-'));
    const watchRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-watch-repo-')));
    const runGit = (args) =>
      execFileSync('git', args, {
        cwd: watchRepoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });

    runGit(['init']);
    runGit(['checkout', '-B', 'main']);
    writeFileSync(join(watchRepoDir, 'README.md'), 'init\n');
    runGit(['add', 'README.md']);
    runGit(['commit', '-m', 'Initial commit']);

    const watchServer = createSidecarServer({
      port: 0,
      token,
      dataDir: watchDataDir,
      gitWatchDebounceMs: 60,
      github: {},
    });

    const { port: watchPort } = await watchServer.start();
    const base = `http://127.0.0.1:${watchPort}`;
    const headers = { 'X-Sidecar-Token': token };

    async function waitForGitSync(sinceGitRev, sinceIssuesRev, predicate) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const res = await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(watchRepoDir)}&sinceGitRev=${sinceGitRev}&sinceIssuesRev=${sinceIssuesRev}`,
          { headers },
        );
        const data = await res.json();
        if (data.changed.git && (!predicate || predicate(data))) {
          return data;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error('Git watcher /api/sync timeout');
    }

    try {
      const initSync = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(watchRepoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
          { headers },
        )
      ).json();
      // Give the leased gitWatcher a moment to finish its async initial snapshot before mutating git
      await new Promise((r) => setTimeout(r, 200));

      // Commit on main
      writeFileSync(join(watchRepoDir, 'README.md'), 'second\n');
      runGit(['add', 'README.md']);
      runGit(['commit', '-m', 'Second commit']);

      const afterCommit = await waitForGitSync(
        initSync.gitRev,
        initSync.issuesRev,
        (d) => d.gitChange?.refsChanged === true,
      );
      assert.equal(afterCommit.gitChange.refsChanged, true);

      // Switch to a new branch
      runGit(['checkout', '-b', 'feat/auto-watch']);

      const afterBranch = await waitForGitSync(
        afterCommit.gitRev,
        afterCommit.issuesRev,
        (d) => d.gitChange?.refsChanged === true && d.git?.branch === 'feat/auto-watch',
      );
      assert.equal(afterBranch.gitChange.refsChanged, true);
      assert.equal(afterBranch.git.branch, 'feat/auto-watch');
    } finally {
      await watchServer.stop();
      rmSync(watchDataDir, { recursive: true, force: true });
      rmSync(watchRepoDir, { recursive: true, force: true });
    }
  });

  it('preserves refsChanged across subsequent working-tree bumps in /api/sync', async () => {
    const revDataDir = mkdtempSync(join(tmpdir(), 'sidecar-rev-data-'));
    const revRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-rev-repo-')));
    const revServer = createSidecarServer({
      port: 0,
      token,
      dataDir: revDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: revRepoDir,
          branch: 'dev',
          headSha: 'abc1234',
          shortSha: 'abc1234',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: null,
        }),
      },
      github: {},
    });

    const { port: revPort } = await revServer.start();
    const base = `http://127.0.0.1:${revPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      const before = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(revRepoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
          { headers },
        )
      ).json();

      // Commit/merge bumps refsChanged=true, then a working-tree edit bumps refsChanged=false
      revServer.syncState.bumpGit(revRepoDir, { refsChanged: true, workingTreeChanged: false });
      revServer.syncState.bumpGit(revRepoDir, { refsChanged: false, workingTreeChanged: true });

      const after = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(revRepoDir)}&sinceGitRev=${before.gitRev}&sinceIssuesRev=${before.issuesRev}`,
          { headers },
        )
      ).json();
      assert.equal(after.changed.git, true);
      assert.equal(after.gitChange.refsChanged, true);
      assert.equal(after.gitChange.workingTreeChanged, true);
    } finally {
      await revServer.stop();
      rmSync(revDataDir, { recursive: true, force: true });
      rmSync(revRepoDir, { recursive: true, force: true });
    }
  });

  it('serves /api/issues/git-links with cache/invalidation and /api/issues custom limit', async () => {
    const linksDataDir = mkdtempSync(join(tmpdir(), 'sidecar-links-data-'));
    const linksRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-links-repo-')));
    const nonGitDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-links-nongit-')));
    let getIndexCalls = 0;
    const listIssueOpts = [];

    const linksServer = createSidecarServer({
      port: 0,
      token,
      dataDir: linksDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async (p) =>
          p === nonGitDir
            ? {
                isGitRepo: false,
                repoPath: p,
                branch: null,
                headSha: null,
                shortSha: null,
                isMerge: false,
                dirtyCount: 0,
                remoteSlug: null,
              }
            : {
                isGitRepo: true,
                repoPath: linksRepoDir,
                branch: 'feat/meal-time-settings-54',
                headSha: 'abc1234',
                shortSha: 'abc1234',
                isMerge: false,
                dirtyCount: 0,
                remoteSlug: 'owner/demo',
              },
        getIssueGitIndex: async () => {
          getIndexCalls += 1;
          return {
            tags: [
              {
                name: 'v1.0.0',
                sha: '111',
                date: '2026-11-20T00:00:00Z',
                message: '',
                prevTag: null,
                commitCount: 2,
              },
            ],
            unreleasedCommitCount: 1,
            issues: {
              54: { commitShas: ['222'], tags: [], releaseTag: null, hasUnreleasedCommits: true },
            },
            commitsBySha: {},
          };
        },
      },
      github: {
        listIssues: async (_r, opts) => {
          listIssueOpts.push(opts);
          return [{ number: 54, title: 'Meal time', state: 'OPEN', labels: [] }];
        },
        listLabels: async () => [],
      },
    });

    const { port: linksPort } = await linksServer.start();
    const base = `http://127.0.0.1:${linksPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      const res1 = await fetch(
        `${base}/api/issues/git-links?repoPath=${encodeURIComponent(linksRepoDir)}`,
        { headers },
      );
      const json1 = await res1.json();
      assert.equal(res1.status, 200);
      assert.equal(json1.available, true);
      assert.equal(json1.branchIssueNumber, 54);
      assert.equal(json1.cached, false);
      assert.equal(getIndexCalls, 1);

      const res2 = await fetch(
        `${base}/api/issues/git-links?repoPath=${encodeURIComponent(linksRepoDir)}`,
        { headers },
      );
      const json2 = await res2.json();
      assert.equal(json2.cached, true);
      assert.equal(getIndexCalls, 1);

      await linksServer.broadcastRepoState(linksRepoDir, 'git-changed');
      const res3 = await fetch(
        `${base}/api/issues/git-links?repoPath=${encodeURIComponent(linksRepoDir)}`,
        { headers },
      );
      const json3 = await res3.json();
      assert.equal(json3.cached, false);
      assert.equal(getIndexCalls, 2);

      const nonGitRes = await fetch(
        `${base}/api/issues/git-links?repoPath=${encodeURIComponent(nonGitDir)}`,
        { headers },
      );
      const nonGitJson = await nonGitRes.json();
      assert.equal(nonGitJson.available, false);
      assert.equal(nonGitJson.branchIssueNumber, null);

      const customLimitRes = await fetch(
        `${base}/api/issues?repoPath=${encodeURIComponent(linksRepoDir)}&state=all&limit=100`,
        { headers },
      );
      assert.equal(customLimitRes.status, 200);
      assert.equal(listIssueOpts[0].state, 'all');
      assert.equal(listIssueOpts[0].limit, 100);
    } finally {
      await linksServer.stop();
      rmSync(linksDataDir, { recursive: true, force: true });
      rmSync(linksRepoDir, { recursive: true, force: true });
      rmSync(nonGitDir, { recursive: true, force: true });
    }
  });

  it('auto-detects multi-repo workspaces, aggregates file statuses/diffs, serves per-subrepo graph, and watches all sub-repos via SSE', async () => {
    const multiDataDir = mkdtempSync(join(tmpdir(), 'sidecar-multi-data-'));
    const parentDir = mkdtempSync(join(tmpdir(), 'sidecar-multi-ws-'));
    const realParent = realpathSync(parentDir);
    const repoA = join(realParent, 'repo-a');
    const repoB = join(realParent, 'repo-b');
    mkdirSync(repoA, { recursive: true });
    mkdirSync(repoB, { recursive: true });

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

    runGit(repoA, ['init', '-b', 'main']);
    writeFileSync(join(repoA, 'app.js'), 'const v = 1;\n');
    writeFileSync(join(repoA, 'removed.txt'), 'bye\n');
    runGit(repoA, ['add', '.']);
    runGit(repoA, ['commit', '-m', 'repo-a initial']);
    writeFileSync(join(repoA, 'app.js'), 'const v = 2;\n');
    rmSync(join(repoA, 'removed.txt'));

    runGit(repoB, ['init', '-b', 'feat/api']);
    writeFileSync(join(repoB, 'index.ts'), 'export const api = 1;\n');
    runGit(repoB, ['add', '.']);
    runGit(repoB, ['commit', '-m', 'repo-b initial']);
    writeFileSync(join(repoB, 'new-note.md'), '# hello\n');

    const multiServer = createSidecarServer({
      port: 0,
      token,
      dataDir: multiDataDir,
      gitWatchDebounceMs: 80,
      github: {},
    });

    const { port: multiPort } = await multiServer.start();
    const base = `http://127.0.0.1:${multiPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      // 1. POST /api/workspace & GET /api/state return isMultiRepo: true with aggregated dirtyCount
      const wsRes = await fetch(`${base}/api/workspace`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: realParent }),
      });
      assert.equal(wsRes.status, 200);
      const wsJson = await wsRes.json();
      assert.equal(wsJson.git.isGitRepo, false);
      assert.equal(wsJson.git.isMultiRepo, true);
      assert.equal(wsJson.git.dirtyCount, 3);
      assert.deepEqual(
        wsJson.git.subRepos.map((r) => ({
          relPath: r.relPath,
          branch: r.branch,
          dirtyCount: r.dirtyCount,
        })),
        [
          { relPath: 'repo-a', branch: 'main', dirtyCount: 2 },
          { relPath: 'repo-b', branch: 'feat/api', dirtyCount: 1 },
        ],
      );

      // 2. GET /api/files/tree aggregates changedFiles and marks sub-repo dir nodes with gitRepo
      const treeRes = await fetch(
        `${base}/api/files/tree?repoPath=${encodeURIComponent(realParent)}`,
        {
          headers,
        },
      );
      assert.equal(treeRes.status, 200);
      const treeJson = await treeRes.json();
      assert.equal(treeJson.isMultiRepo, true);
      assert.equal(treeJson.subRepos.length, 2);
      assert.deepEqual(
        treeJson.changedFiles.map((f) => ({ path: f.path, status: f.status, subRepo: f.subRepo })),
        [
          { path: 'repo-a/app.js', status: 'M', subRepo: 'repo-a' },
          { path: 'repo-a/removed.txt', status: 'D', subRepo: 'repo-a' },
          { path: 'repo-b/new-note.md', status: '?', subRepo: 'repo-b' },
        ],
      );
      const nodeA = treeJson.tree.find((n) => n.name === 'repo-a');
      const nodeB = treeJson.tree.find((n) => n.name === 'repo-b');
      assert.equal(nodeA?.gitRepo?.branch, 'main');
      assert.equal(nodeA?.gitRepo?.dirtyCount, 2);
      assert.equal(nodeB?.gitRepo?.branch, 'feat/api');
      assert.equal(nodeB?.gitRepo?.dirtyCount, 1);

      // 3. GET /api/files/search retains git status across sub-repos
      const searchRes = await fetch(
        `${base}/api/files/search?repoPath=${encodeURIComponent(realParent)}&q=app.js`,
        { headers },
      );
      const searchJson = await searchRes.json();
      const appResult = searchJson.results.find((r) => r.path === 'repo-a/app.js');
      assert.equal(appResult?.status, 'M');

      // 4. GET /api/files/content resolves diff from owning sub-repo (modified, deleted, untracked)
      const modContent = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(realParent)}&path=${encodeURIComponent('repo-a/app.js')}`,
          { headers },
        )
      ).json();
      assert.equal(modContent.status?.status, 'M');
      assert.equal(modContent.status?.subRepo, 'repo-a');
      assert.match(modContent.diff, /\+const v = 2;/);

      const delContent = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(realParent)}&path=${encodeURIComponent('repo-a/removed.txt')}`,
          { headers },
        )
      ).json();
      assert.equal(delContent.deleted, true);
      assert.equal(delContent.status?.status, 'D');
      assert.match(delContent.diff, /-bye/);

      const untrackedContent = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(realParent)}&path=${encodeURIComponent('repo-b/new-note.md')}`,
          { headers },
        )
      ).json();
      assert.equal(untrackedContent.status?.status, '?');
      assert.match(untrackedContent.diff, /\+# hello/);

      // 5. GET /api/git/graph works per sub-repo
      const graphA = await (
        await fetch(`${base}/api/git/graph?repoPath=${encodeURIComponent(repoA)}`, { headers })
      ).json();
      assert.equal(graphA.available, true);
      assert.equal(graphA.commits[0].subject, 'repo-a initial');

      const graphB = await (
        await fetch(`${base}/api/git/graph?repoPath=${encodeURIComponent(repoB)}`, { headers })
      ).json();
      assert.equal(graphB.available, true);
      assert.equal(graphB.commits[0].subject, 'repo-b initial');

      // 6. GET /api/sync watches sub-repos and propagates git + issue changes for parent workspace
      const multiInitSync = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(realParent)}&gitRepoPath=${encodeURIComponent(repoB)}&sinceGitRev=${wsJson.syncRevision.gitRev}&sinceIssuesRev=${wsJson.syncRevision.issuesRev}`,
          { headers },
        )
      ).json();
      await new Promise((r) => setTimeout(r, 200));

      runGit(repoB, ['add', 'new-note.md']);
      runGit(repoB, ['commit', '-m', 'repo-b second commit']);

      let multiSynced = null;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const res = await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(realParent)}&gitRepoPath=${encodeURIComponent(repoB)}&sinceGitRev=${multiInitSync.gitRev}&sinceIssuesRev=${multiInitSync.issuesRev}`,
          { headers },
        );
        const data = await res.json();
        if (data.changed.git && data.gitChange?.refsChanged) {
          multiSynced = data;
          break;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.ok(multiSynced, 'expected /api/sync to receive sub-repo git change');
      assert.equal(multiSynced.gitChange.refsChanged, true);
      assert.equal(multiSynced.gitChange.changedSubRepoPath, repoB);

      // Sub-repo issue invalidation surfaces via /api/sync when gitRepoPath is supplied
      multiServer.syncState.bumpIssues({ repoPath: repoB, issueNumber: 42 });
      const subIssueSync = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(realParent)}&gitRepoPath=${encodeURIComponent(repoB)}&sinceGitRev=${multiSynced.gitRev}&sinceIssuesRev=${multiSynced.issuesRev}`,
          { headers },
        )
      ).json();
      assert.equal(subIssueSync.changed.issues, true);
      assert.equal(subIssueSync.issuesInvalidated?.issueNumber, 42);
    } finally {
      await multiServer.stop();
      rmSync(multiDataDir, { recursive: true, force: true });
      rmSync(parentDir, { recursive: true, force: true });
    }
  });

  it('tracks git/issue revisions via GET /api/sync and returns fresh git only when changed', async () => {
    const syncDataDir = mkdtempSync(join(tmpdir(), 'sidecar-sync-data-'));
    const syncRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-sync-repo-')));
    writeFileSync(join(syncRepoDir, 'hello.txt'), 'v1\n');

    let dirty = 0;
    const syncServer = createSidecarServer({
      port: 0,
      token,
      dataDir: syncDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: syncRepoDir,
          branch: 'main',
          headSha: 'aaaa1111',
          shortSha: 'aaaa111',
          isMerge: false,
          dirtyCount: dirty,
          remoteSlug: 'owner/sync-demo',
        }),
      },
      github: {},
    });

    const { port: syncPort } = await syncServer.start();
    const base = `http://127.0.0.1:${syncPort}`;
    const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

    try {
      const initial = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(syncRepoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
          { headers },
        )
      ).json();
      assert.equal(initial.changed.git, false);
      assert.equal(initial.changed.issues, false);
      assert.equal(initial.git, null);

      // Saving a workspace file bumps gitRev; next /api/sync returns changed.git=true with fresh git
      dirty = 1;
      const contentJson = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(syncRepoDir)}&path=hello.txt`,
          { headers },
        )
      ).json();
      const saveRes = await fetch(`${base}/api/files/content`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          repoPath: syncRepoDir,
          path: 'hello.txt',
          content: 'v2\n',
          baseHash: contentJson.contentHash,
        }),
      });
      assert.equal(saveRes.status, 200);

      const afterGit = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(syncRepoDir)}&sinceGitRev=${initial.gitRev}&sinceIssuesRev=${initial.issuesRev}`,
          { headers },
        )
      ).json();
      assert.equal(afterGit.changed.git, true);
      assert.equal(afterGit.changed.issues, false);
      assert.equal(afterGit.git?.dirtyCount, 1);
      assert.ok(afterGit.gitRev > initial.gitRev);

      // Subsequent sync at latest revision returns no git payload
      const steady = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(syncRepoDir)}&sinceGitRev=${afterGit.gitRev}&sinceIssuesRev=${afterGit.issuesRev}`,
          { headers },
        )
      ).json();
      assert.equal(steady.changed.git, false);
      assert.equal(steady.git, null);
    } finally {
      await syncServer.stop();
      rmSync(syncDataDir, { recursive: true, force: true });
      rmSync(syncRepoDir, { recursive: true, force: true });
    }
  });

  it('matches NFC git status paths with NFD Korean filenames in /api/files/tree and /api/files/content', async () => {
    const uniDataDir = mkdtempSync(join(tmpdir(), 'sidecar-uni-data-'));
    const uniRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-uni-repo-')));
    const dirNfd = '문서'.normalize('NFD');
    const fileNfd = '한글.md'.normalize('NFD');
    const relNfd = `${dirNfd}/${fileNfd}`;
    const relNfc = '문서/한글.md'.normalize('NFC');
    mkdirSync(join(uniRepoDir, dirNfd), { recursive: true });
    writeFileSync(join(uniRepoDir, relNfd), '원본\n수정됨\n');
    const diffCalls = [];

    const uniServer = createSidecarServer({
      port: 0,
      token,
      dataDir: uniDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: uniRepoDir,
          branch: 'main',
          dirtyCount: 1,
        }),
        getWorkingTreeStatus: async () => ({
          files: [
            {
              path: relNfc,
              oldPath: null,
              status: 'M',
              staged: false,
              unstaged: true,
              additions: 1,
              deletions: 1,
            },
          ],
        }),
        getFileDiff: async (_repo, rel) => {
          diffCalls.push(rel);
          return `diff --git a/${rel} b/${rel}\n-이전\n+수정됨\n`;
        },
      },
      github: {},
    });

    const { port: uniPort } = await uniServer.start();
    const base = `http://127.0.0.1:${uniPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      const treeJson = await (
        await fetch(`${base}/api/files/tree?repoPath=${encodeURIComponent(uniRepoDir)}`, {
          headers,
        })
      ).json();
      const docDir = treeJson.tree.find((n) => n.type === 'dir');
      assert.ok(docDir);
      assert.equal(docDir.changedCount, 1);
      assert.ok(Array.isArray(docDir.children));
      const docFile = docDir.children.find((n) => n.type === 'file');
      assert.ok(docFile);
      assert.equal(docFile.status, 'M');
      assert.equal(docFile.additions, 1);
      assert.equal(docFile.deletions, 1);

      const contentJson = await (
        await fetch(
          `${base}/api/files/content?repoPath=${encodeURIComponent(uniRepoDir)}&path=${encodeURIComponent(relNfd)}`,
          { headers },
        )
      ).json();
      assert.equal(contentJson.status?.status, 'M');
      assert.equal(contentJson.status?.additions, 1);
      assert.equal(contentJson.status?.deletions, 1);
      assert.match(contentJson.diff, /\+수정됨/);
      assert.equal(diffCalls[0], relNfc);
    } finally {
      await uniServer.stop();
      rmSync(uniDataDir, { recursive: true, force: true });
      rmSync(uniRepoDir, { recursive: true, force: true });
    }
  });

  it('uses path-scoped status on GET /api/files/content and async size-free entries on GET /api/files/tree', async () => {
    const perfDataDir = mkdtempSync(join(tmpdir(), 'sidecar-perf-data-'));
    const perfRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-perf-repo-')));
    const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-perf-outside-')));
    const run = (args) =>
      execFileSync('git', args, {
        cwd: perfRepoDir,
        encoding: 'utf-8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      }).trim();

    run(['init', '-b', 'main']);
    mkdirSync(join(perfRepoDir, 'sub'), { recursive: true });
    mkdirSync(join(perfRepoDir, '문서'), { recursive: true });
    writeFileSync(join(perfRepoDir, 'clean.txt'), 'clean\n');
    writeFileSync(join(perfRepoDir, 'sub', 'mod.txt'), 'a\nb\n');
    writeFileSync(join(perfRepoDir, 'old.txt'), '1\n2\n3\n4\n5\n');
    writeFileSync(join(perfRepoDir, 'gone.txt'), 'gone\n');
    writeFileSync(join(perfRepoDir, '문서', '노트.md'), '초안\n');
    run(['add', '.']);
    run(['commit', '-m', 'chore: init']);

    writeFileSync(join(perfRepoDir, 'sub', 'mod.txt'), 'a\nb\nc\n');
    run(['mv', 'old.txt', 'renamed.txt']);
    writeFileSync(join(perfRepoDir, 'renamed.txt'), '1\n2\n3\n4\n5\n6\n');
    run(['add', 'renamed.txt']);
    rmSync(join(perfRepoDir, 'gone.txt'));
    writeFileSync(join(perfRepoDir, 'new.txt'), 'hello\n');
    writeFileSync(join(perfRepoDir, '문서', '노트.md'), '초안\n추가\n');
    symlinkSync(outsideDir, join(perfRepoDir, 'escape-dir'));

    const realGit = createGitClient();
    let fullStatusCalls = 0;
    const perfServer = createSidecarServer({
      port: 0,
      token,
      dataDir: perfDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        ...realGit,
        getWorkingTreeStatus: async (...args) => {
          fullStatusCalls += 1;
          return realGit.getWorkingTreeStatus(...args);
        },
      },
      github: {},
    });

    const { port: perfPort } = await perfServer.start();
    const base = `http://127.0.0.1:${perfPort}`;
    const headers = { 'X-Sidecar-Token': token };
    const repoQs = `repoPath=${encodeURIComponent(perfRepoDir)}`;

    try {
      // GET /api/files/content must never scan whole-repo status
      const cleanJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=clean.txt`, { headers })
      ).json();
      assert.equal(cleanJson.status, null);
      assert.equal(cleanJson.size, 6);

      const modJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=sub/mod.txt`, { headers })
      ).json();
      assert.equal(modJson.status?.status, 'M');
      assert.equal(modJson.status?.additions, 1);
      assert.match(modJson.diff, /\+c/);

      const renamedJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=renamed.txt`, { headers })
      ).json();
      assert.equal(renamedJson.status?.status, 'R');
      assert.equal(renamedJson.status?.oldPath, 'old.txt');

      const untrackedJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=new.txt`, { headers })
      ).json();
      assert.equal(untrackedJson.status?.status, '?');
      assert.match(untrackedJson.diff, /\+hello/);

      const deletedJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=gone.txt`, { headers })
      ).json();
      assert.equal(deletedJson.deleted, true);
      assert.equal(deletedJson.status?.status, 'D');
      assert.match(deletedJson.diff, /-gone/);

      const nfdPath = '문서/노트.md'.normalize('NFD');
      const koreanJson = await (
        await fetch(`${base}/api/files/content?${repoQs}&path=${encodeURIComponent(nfdPath)}`, {
          headers,
        })
      ).json();
      assert.equal(koreanJson.status?.status, 'M');
      assert.match(koreanJson.diff, /\+추가/);

      assert.equal(
        (await fetch(`${base}/api/files/content?${repoQs}&path=missing.txt`, { headers })).status,
        404,
      );
      assert.equal(
        (await fetch(`${base}/api/files/content?${repoQs}&path=sub`, { headers })).status,
        400,
      );
      assert.equal(
        (await fetch(`${base}/api/files/content?${repoQs}&path=escape-dir`, { headers })).status,
        403,
      );
      assert.equal(fullStatusCalls, 0);

      // GET /api/files/tree omits per-file size while keeping accurate dir error codes
      const treeJson = await (await fetch(`${base}/api/files/tree?${repoQs}`, { headers })).json();
      const fileEntries = treeJson.tree.filter((n) => n.type === 'file');
      assert.ok(fileEntries.length > 0);
      for (const entry of fileEntries) {
        assert.equal(Object.hasOwn(entry, 'size'), false);
      }

      const dirJson = await (
        await fetch(`${base}/api/files/tree?${repoQs}&dir=sub`, { headers })
      ).json();
      assert.equal(dirJson.entries.length, 1);
      assert.equal(Object.hasOwn(dirJson.entries[0], 'size'), false);

      assert.equal(
        (await fetch(`${base}/api/files/tree?${repoQs}&dir=clean.txt`, { headers })).status,
        400,
      );
      assert.equal(
        (await fetch(`${base}/api/files/tree?${repoQs}&dir=escape-dir`, { headers })).status,
        403,
      );
      assert.equal(
        (await fetch(`${base}/api/files/tree?${repoQs}&dir=missing-dir`, { headers })).status,
        404,
      );
    } finally {
      await perfServer.stop();
      rmSync(perfDataDir, { recursive: true, force: true });
      rmSync(perfRepoDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('merges fresh driveLinks in /api/issues/git-links and validates branch param in /api/git/graph', async () => {
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'X-Sidecar-Token': token };

    setIssueDriveLink(
      {
        repo: 'owner/demo',
        issueNumber: 1,
        fileId: 'drive-file-123',
        fileName: '설계문서.md',
      },
      { dataDir },
    );

    const linksRes = await fetch(
      `${base}/api/issues/git-links?repoPath=${encodeURIComponent(repoDir)}`,
      { headers },
    );
    assert.equal(linksRes.status, 200);
    const linksJson = await linksRes.json();
    assert.equal(linksJson.driveLinks?.['1']?.fileId, 'drive-file-123');
    assert.equal(linksJson.driveLinks?.['1']?.fileName, '설계문서.md');
    assert.equal(linksJson.driveLinks?.['1']?.completed, false);
    assert.equal(
      linksJson.driveLinks?.['1']?.driveUrl,
      'https://drive.google.com/open?id=drive-file-123',
    );

    // Updating drive link appears even on cached git-links hit
    setIssueDriveLink(
      {
        repo: 'owner/demo',
        issueNumber: 1,
        fileId: 'drive-file-123',
        fileName: '[완료]_설계문서.md',
      },
      { dataDir },
    );
    const cachedLinksJson = await (
      await fetch(`${base}/api/issues/git-links?repoPath=${encodeURIComponent(repoDir)}`, {
        headers,
      })
    ).json();
    assert.equal(cachedLinksJson.cached, true);
    assert.equal(cachedLinksJson.driveLinks?.['1']?.completed, true);

    const badBranchRes = await fetch(
      `${base}/api/git/graph?repoPath=${encodeURIComponent(repoDir)}&branch=--all`,
      { headers },
    );
    assert.equal(badBranchRes.status, 400);
    assert.deepEqual(await badBranchRes.json(), { error: 'Invalid branch' });
  });

  it('serves /api/git/diff-bundle for single repo and guards ambiguous multi-repo workspaces', async () => {
    const mrDataDir = mkdtempSync(join(tmpdir(), 'sidecar-bundle-data-'));
    const mrRoot = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-bundle-root-')));
    const subA = join(mrRoot, 'sub-a');
    const subB = join(mrRoot, 'sub-b');
    mkdirSync(subA, { recursive: true });
    mkdirSync(subB, { recursive: true });

    const seenTargets = [];
    const mrServer = createSidecarServer({
      port: 0,
      token,
      dataDir: mrDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({ isGitRepo: false, repoPath: mrRoot }),
        discoverSubRepos: async () => [
          { name: 'sub-a', relPath: 'sub-a', repoPath: subA, branch: 'main', dirtyCount: 1 },
          { name: 'sub-b', relPath: 'sub-b', repoPath: subB, branch: 'main', dirtyCount: 2 },
        ],
        getWorkingTreeStatus: async () => ({ files: [{ path: 'x.js', status: 'M' }] }),
        getDiffBundle: async (targetPath, opts) => {
          seenTargets.push({ targetPath, opts });
          return {
            repoPath: targetPath,
            branch: 'main',
            branchIssueNumber: null,
            mode: opts.mode,
            resolvedMode: 'working',
            baseRef: null,
            counts: { total: 1, staged: 0, unstaged: 1, untracked: 0 },
            files: [{ path: 'x.js', status: 'M', additions: 1, deletions: 0 }],
            diffText: '+x',
            includedDiffCount: 1,
            omittedDiffFiles: [],
            truncated: false,
            totalAdditions: 1,
            totalDeletions: 0,
          };
        },
      },
    });
    const mrPort = (await mrServer.start()).port;
    const mrBase = `http://127.0.0.1:${mrPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      // Ambiguous multi-repo without subRepo returns 400
      const ambRes = await fetch(
        `${mrBase}/api/git/diff-bundle?repoPath=${encodeURIComponent(mrRoot)}`,
        { headers },
      );
      assert.equal(ambRes.status, 400);
      assert.match((await ambRes.json()).error, /하위 저장소/);

      // Invalid subRepo returns 400
      const badSubRes = await fetch(
        `${mrBase}/api/git/diff-bundle?repoPath=${encodeURIComponent(mrRoot)}&subRepo=nope`,
        { headers },
      );
      assert.equal(badSubRes.status, 400);

      // Explicit subRepo succeeds
      const okRes = await fetch(
        `${mrBase}/api/git/diff-bundle?repoPath=${encodeURIComponent(mrRoot)}&subRepo=sub-b&mode=working&excludeTests=1`,
        { headers },
      );
      assert.equal(okRes.status, 200);
      const okJson = await okRes.json();
      assert.equal(okJson.repoPath, subB);
      assert.equal(seenTargets.length, 1);
      assert.equal(seenTargets[0].targetPath, subB);
      assert.equal(seenTargets[0].opts.excludeTests, true);
    } finally {
      await mrServer.stop();
      rmSync(mrDataDir, { recursive: true, force: true });
      rmSync(mrRoot, { recursive: true, force: true });
    }
  });

  it('serves stash CRUD endpoints, validates stash refs, and exposes gitOperation on conflict', async () => {
    const stDataDir = mkdtempSync(join(tmpdir(), 'sidecar-stash-data-'));
    const stRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-stash-repo-')));
    writeFileSync(join(stRepoDir, 'conflict.txt'), '<<<<<<<\n');
    const stashes = [
      {
        ref: 'stash@{0}',
        index: 0,
        sha: 'abc1234567',
        shortSha: 'abc1234',
        createdAt: '2026-12-28T10:00:00Z',
        branch: 'dev',
        message: 'wip',
      },
    ];
    const stServer = createSidecarServer({
      port: 0,
      token,
      dataDir: stDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: stRepoDir,
          branch: 'dev',
          dirtyCount: 1,
        }),
        getWorkingTreeStatus: async () => ({
          files: [{ path: 'conflict.txt', status: 'U', staged: true, unstaged: true }],
        }),
        getRepoOperationState: async () => 'merge',
        listStashes: async () => [...stashes],
        getStashDetail: async (_r, ref) => ({
          ref,
          files: [{ path: 'conflict.txt', additions: 1, deletions: 0 }],
        }),
        createStash: async (_r, opts) => {
          stashes.unshift({
            ref: 'stash@{0}',
            index: 0,
            sha: 'def1234567',
            shortSha: 'def1234',
            createdAt: '2026-12-28T11:00:00Z',
            branch: 'dev',
            message: opts.message || 'saved',
          });
          return { created: true };
        },
        applyStash: async (_r, _ref, opts) => ({
          ok: true,
          conflict: Boolean(opts.pop),
          dropped: false,
          conflictFiles: opts.pop ? ['conflict.txt'] : [],
        }),
        dropStash: async () => {
          stashes.shift();
          return { ok: true };
        },
      },
    });
    const stPort = (await stServer.start()).port;
    const stBase = `http://127.0.0.1:${stPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };

    try {
      // Conflict tree includes gitOperation
      const treeJson = await (
        await fetch(`${stBase}/api/files/tree?repoPath=${encodeURIComponent(stRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(treeJson.gitOperation, 'merge');

      // List + detail
      const listJson = await (
        await fetch(`${stBase}/api/git/stashes?repoPath=${encodeURIComponent(stRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(listJson.available, true);
      assert.equal(listJson.stashes.length, 1);

      const detailJson = await (
        await fetch(
          `${stBase}/api/git/stash-detail?repoPath=${encodeURIComponent(stRepoDir)}&ref=${encodeURIComponent('stash@{0}')}`,
          { headers },
        )
      ).json();
      assert.equal(detailJson.files.length, 1);

      // Invalid ref returns 400
      assert.equal(
        (
          await fetch(
            `${stBase}/api/git/stash-detail?repoPath=${encodeURIComponent(stRepoDir)}&ref=bad`,
            { headers },
          )
        ).status,
        400,
      );
      assert.equal(
        (
          await fetch(`${stBase}/api/git/stashes/apply`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ repoPath: stRepoDir, ref: 'HEAD', pop: false }),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await fetch(`${stBase}/api/git/stashes`, {
            method: 'DELETE',
            headers,
            body: JSON.stringify({ repoPath: stRepoDir, ref: '../bad' }),
          })
        ).status,
        400,
      );

      // Create, apply (conflict), drop
      const createJson = await (
        await fetch(`${stBase}/api/git/stashes`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            repoPath: stRepoDir,
            message: 'new stash',
            includeUntracked: true,
          }),
        })
      ).json();
      assert.equal(createJson.created, true);
      assert.equal(createJson.stashes.length, 2);

      const applyJson = await (
        await fetch(`${stBase}/api/git/stashes/apply`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ repoPath: stRepoDir, ref: 'stash@{0}', pop: true }),
        })
      ).json();
      assert.equal(applyJson.conflict, true);
      assert.deepEqual(applyJson.conflictFiles, ['conflict.txt']);

      const dropJson = await (
        await fetch(`${stBase}/api/git/stashes`, {
          method: 'DELETE',
          headers,
          body: JSON.stringify({ repoPath: stRepoDir, ref: 'stash@{0}' }),
        })
      ).json();
      assert.equal(dropJson.ok, true);
      assert.equal(dropJson.stashes.length, 1);
    } finally {
      await stServer.stop();
      rmSync(stDataDir, { recursive: true, force: true });
      rmSync(stRepoDir, { recursive: true, force: true });
    }
  });

  it('serves GET /api/git/blame with caching, untracked/non-git guards, and blameAvailable flags', async () => {
    const blDataDir = mkdtempSync(join(tmpdir(), 'sidecar-blame-data-'));
    const blRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-blame-repo-')));
    const nonGitDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-blame-nogit-')));
    mkdirSync(join(blRepoDir, '.git'), { recursive: true });
    writeFileSync(join(blRepoDir, 'tracked.js'), 'const a = 1;\nconst b = 2;\n');
    writeFileSync(join(blRepoDir, 'untracked.js'), 'const u = 1;\n');
    writeFileSync(join(nonGitDir, 'plain.txt'), 'hello\n');

    let blameCalls = 0;
    const sha = '1111111111111111111111111111111111111111';
    const blServer = createSidecarServer({
      port: 0,
      token,
      dataDir: blDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async (dir) =>
          dir === blRepoDir
            ? { isGitRepo: true, repoPath: blRepoDir, branch: 'main', headSha: sha, dirtyCount: 1 }
            : { isGitRepo: false, repoPath: dir, branch: null, headSha: null, dirtyCount: 0 },
        discoverSubRepos: async () => [],
        getWorkingTreeStatus: async () => ({
          files: [{ path: 'untracked.js', status: '?', staged: false, unstaged: false }],
        }),
        getFileWorkingTreeStatus: async (_r, p) =>
          p === 'untracked.js'
            ? { path: 'untracked.js', status: '?', staged: false, unstaged: false }
            : null,
        getFileDiff: async () => '',
        getFileBlame: async (_repo, relPath) => {
          blameCalls += 1;
          if (relPath === 'untracked.js') {
            return {
              available: false,
              reason: 'untracked',
              commits: {},
              lineShas: [],
              startLine: 1,
              endLine: 0,
            };
          }
          return {
            available: true,
            startLine: 1,
            endLine: 2,
            lineShas: [sha, sha],
            commits: {
              [sha]: {
                sha,
                shortSha: '1111111',
                uncommitted: false,
                authorName: 'Kim',
                authorEmail: 'kim@example.com',
                authoredAt: '2026-12-20T00:00:00.000Z',
                summary: 'feat: blame 테스트 (#13)',
                issueNumbers: [13],
              },
            },
          };
        },
      },
      github: {},
    });
    const { port: blPort } = await blServer.start();
    const blBase = `http://127.0.0.1:${blPort}`;
    const headers = { 'X-Sidecar-Token': token };

    try {
      const trackedContent = await (
        await fetch(
          `${blBase}/api/files/content?repoPath=${encodeURIComponent(blRepoDir)}&path=tracked.js`,
          { headers },
        )
      ).json();
      assert.equal(trackedContent.blameAvailable, true);
      assert.equal(trackedContent.blameRepoPath, blRepoDir);

      const untrackedContent = await (
        await fetch(
          `${blBase}/api/files/content?repoPath=${encodeURIComponent(blRepoDir)}&path=untracked.js`,
          { headers },
        )
      ).json();
      assert.equal(untrackedContent.blameAvailable, false);

      const nonGitContent = await (
        await fetch(
          `${blBase}/api/files/content?repoPath=${encodeURIComponent(nonGitDir)}&path=plain.txt`,
          { headers },
        )
      ).json();
      assert.equal(nonGitContent.blameAvailable, false);

      const firstBlame = await (
        await fetch(
          `${blBase}/api/git/blame?repoPath=${encodeURIComponent(blRepoDir)}&path=tracked.js`,
          { headers },
        )
      ).json();
      assert.equal(firstBlame.available, true);
      assert.equal(firstBlame.cached, false);
      assert.deepEqual(firstBlame.commits[sha].issueNumbers, [13]);
      assert.equal(blameCalls, 1);

      const cachedBlame = await (
        await fetch(
          `${blBase}/api/git/blame?repoPath=${encodeURIComponent(blRepoDir)}&path=tracked.js`,
          { headers },
        )
      ).json();
      assert.equal(cachedBlame.available, true);
      assert.equal(cachedBlame.cached, true);
      assert.equal(blameCalls, 1);

      const untrackedBlame = await (
        await fetch(
          `${blBase}/api/git/blame?repoPath=${encodeURIComponent(blRepoDir)}&path=untracked.js`,
          { headers },
        )
      ).json();
      assert.equal(untrackedBlame.available, false);
      assert.equal(untrackedBlame.reason, 'untracked');

      const nonGitBlame = await (
        await fetch(
          `${blBase}/api/git/blame?repoPath=${encodeURIComponent(nonGitDir)}&path=plain.txt`,
          { headers },
        )
      ).json();
      assert.equal(nonGitBlame.available, false);
      assert.equal(nonGitBlame.reason, 'not_git_repo');
    } finally {
      await blServer.stop();
      rmSync(blDataDir, { recursive: true, force: true });
      rmSync(blRepoDir, { recursive: true, force: true });
      rmSync(nonGitDir, { recursive: true, force: true });
    }
  });

  it('serves GET /api/files/search-content with ignore, binary, size, per-file, and result caps', async () => {
    const csDataDir = mkdtempSync(join(tmpdir(), 'sidecar-cs-data-'));
    const csRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-cs-repo-')));
    mkdirSync(join(csRepoDir, 'src'), { recursive: true });
    mkdirSync(join(csRepoDir, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(csRepoDir, 'dist'), { recursive: true });

    writeFileSync(
      join(csRepoDir, 'src', 'alpha.ts'),
      [
        'export const NEEDLE_TOKEN = 1;',
        'const other = 2;',
        'console.log(NEEDLE_TOKEN);',
        'return NEEDLE_TOKEN + 1;',
        'const fourth = NEEDLE_TOKEN;',
      ].join('\n'),
    );
    writeFileSync(join(csRepoDir, 'src', 'beta.ts'), 'const x = "needle_token";\n');
    writeFileSync(join(csRepoDir, 'node_modules', 'pkg', 'index.js'), 'NEEDLE_TOKEN\n');
    writeFileSync(join(csRepoDir, 'dist', 'bundle.js'), 'NEEDLE_TOKEN\n');
    writeFileSync(join(csRepoDir, 'package-lock.json'), '{"a":"NEEDLE_TOKEN"}\n');
    writeFileSync(
      join(csRepoDir, 'src', 'binary.bin'),
      Buffer.concat([Buffer.from('NEEDLE_TOKEN'), Buffer.from([0x00, 0x01])]),
    );
    writeFileSync(join(csRepoDir, 'src', 'huge.txt'), `NEEDLE_TOKEN\n${'a'.repeat(520 * 1024)}`);

    const csServer = createSidecarServer({
      port: 0,
      token,
      dataDir: csDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({ isGitRepo: false, repoPath: csRepoDir }),
        getWorkingTreeStatus: async () => ({ files: [] }),
      },
      github: {},
    });
    const { port: csPort } = await csServer.start();
    const headers = { 'X-Sidecar-Token': token };
    const searchContent = async (params) => {
      const qs = new URLSearchParams({ repoPath: csRepoDir, ...params });
      const res = await fetch(`http://127.0.0.1:${csPort}/api/files/search-content?${qs}`, {
        headers,
      });
      return { status: res.status, body: await res.json() };
    };

    try {
      // Short query (< 2 chars) returns empty immediately
      const shortRes = await searchContent({ q: 'N' });
      assert.equal(shortRes.status, 200);
      assert.deepEqual(shortRes.body.results, []);

      // Matches src/alpha.ts (capped at 3 matches/file) + src/beta.ts (case-insensitive)
      const okRes = await searchContent({ q: 'NEEDLE_TOKEN' });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.body.truncated, false);
      const alphaMatches = okRes.body.results.filter((r) => r.path === 'src/alpha.ts');
      const betaMatches = okRes.body.results.filter((r) => r.path === 'src/beta.ts');
      assert.equal(alphaMatches.length, 3);
      assert.equal(alphaMatches[0].line, 1);
      assert.equal(betaMatches.length, 1);
      assert.equal(okRes.body.results.length, 4);

      // Total limit triggers truncated flag
      const capRes = await searchContent({ q: 'NEEDLE_TOKEN', limit: '2' });
      assert.equal(capRes.status, 200);
      assert.equal(capRes.body.results.length, 2);
      assert.equal(capRes.body.truncated, true);
    } finally {
      await csServer.stop();
      rmSync(csRepoDir, { recursive: true, force: true });
      rmSync(csDataDir, { recursive: true, force: true });
    }
  });

  it('serves POST /api/diagrams/render with per-block isolation and returns baseRevision metadata for images/SVGs', async () => {
    const dgDataDir = mkdtempSync(join(tmpdir(), 'sidecar-dg-data-'));
    const dgRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-dg-repo-')));
    mkdirSync(join(dgRepoDir, '.git'), { recursive: true });
    writeFileSync(join(dgRepoDir, 'new.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    writeFileSync(join(dgRepoDir, 'mod.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    const dgServer = createSidecarServer({
      port: 0,
      token,
      dataDir: dgDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: dgRepoDir,
          branch: 'main',
          dirtyCount: 2,
        }),
        getFileWorkingTreeStatus: async (_r, p) =>
          p === 'new.svg'
            ? { path: 'new.svg', status: '?', staged: false, unstaged: false }
            : { path: 'mod.png', status: 'M', staged: false, unstaged: true },
        getFileDiff: async () => '',
      },
      github: {},
    });
    const { port: dgPort } = await dgServer.start();
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };

    try {
      const renderRes = await fetch(`http://127.0.0.1:${dgPort}/api/diagrams/render`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          theme: 'light',
          blocks: [
            { id: 'ok', source: 'flowchart LR\n  A --> B' },
            { id: 'unsup', source: 'gantt\n  title X' },
            { id: 'bad', source: 'invalidHeader\n  A --> B' },
          ],
        }),
      });
      assert.equal(renderRes.status, 200);
      const { results } = await renderRes.json();
      assert.equal(results.ok.ok, true);
      assert.match(results.ok.svg, /<svg\b/i);
      assert.equal(results.unsup.ok, false);
      assert.equal(results.unsup.unsupported, true);
      assert.equal(results.bad.ok, false);

      const newSvgMeta = await (
        await fetch(
          `http://127.0.0.1:${dgPort}/api/files/content?repoPath=${encodeURIComponent(dgRepoDir)}&path=new.svg`,
          { headers },
        )
      ).json();
      assert.equal(newSvgMeta.hasBaseRevision, false);

      const modPngMeta = await (
        await fetch(
          `http://127.0.0.1:${dgPort}/api/files/content?repoPath=${encodeURIComponent(dgRepoDir)}&path=mod.png`,
          { headers },
        )
      ).json();
      assert.equal(modPngMeta.hasBaseRevision, true);
      assert.equal(modPngMeta.baseRef, 'HEAD');
    } finally {
      await dgServer.stop();
      rmSync(dgRepoDir, { recursive: true, force: true });
      rmSync(dgDataDir, { recursive: true, force: true });
    }
  });

  it('stores and serves ephemeral PNG captures via POST /api/captures and GET /api/captures/:id', async () => {
    const capDataDir = mkdtempSync(join(tmpdir(), 'sidecar-cap-data-'));
    const capServer = createSidecarServer({
      port: 0,
      token,
      dataDir: capDataDir,
      watchGit: false,
      git: {},
      github: {},
    });
    const { port: capPort } = await capServer.start();
    const capBase = `http://127.0.0.1:${capPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };
    // Minimal 1x1 transparent PNG
    const validPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const validDataUrl = `data:image/png;base64,${validPngB64}`;

    try {
      const badMime = await fetch(`${capBase}/api/captures`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ dataUrl: 'data:image/jpeg;base64,AAAA' }),
      });
      assert.equal(badMime.status, 400);

      const oversizeBuf = Buffer.alloc(390 * 1024, 1);
      const tooBig = await fetch(`${capBase}/api/captures`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dataUrl: `data:image/png;base64,${oversizeBuf.toString('base64')}`,
        }),
      });
      assert.equal(tooBig.status, 413);

      const badId = await fetch(`${capBase}/api/captures/not-hex`, { headers });
      assert.equal(badId.status, 400);

      const missing = await fetch(`${capBase}/api/captures/${'a'.repeat(32)}`, { headers });
      assert.equal(missing.status, 404);

      const createdRes = await fetch(`${capBase}/api/captures`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ dataUrl: validDataUrl, name: 'btn-L10.png' }),
      });
      assert.equal(createdRes.status, 201);
      const created = await createdRes.json();
      assert.match(created.id, /^[0-9a-f]{32}$/);
      assert.equal(created.uri, `devflow://captures/${created.id}.png`);
      assert.equal(created.mimeType, 'image/png');

      const fetched = await fetch(`${capBase}/api/captures/${created.id}`, { headers });
      assert.equal(fetched.status, 200);
      assert.equal(fetched.headers.get('content-type'), 'image/png');
      const fetchedBuf = Buffer.from(await fetched.arrayBuffer());
      assert.deepEqual(fetchedBuf, Buffer.from(validPngB64, 'base64'));
    } finally {
      await capServer.stop();
      rmSync(capDataDir, { recursive: true, force: true });
    }
  });

  it('persists, validates, resets workspace presets and lists branches via HTTP endpoints', async () => {
    const pDataDir = mkdtempSync(join(tmpdir(), 'sidecar-preset-data-'));
    const pRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-preset-repo-')));
    let gitLinksCalls = 0;
    const pServer = createSidecarServer({
      port: 0,
      token,
      dataDir: pDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: pRepoDir,
          branch: 'staging',
          headSha: 'abc1234',
          shortSha: 'abc1234',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: 'owner/demo',
        }),
        listBranches: async () => ({
          local: ['prod', 'staging'],
          remote: ['origin/prod'],
          all: ['prod', 'staging'],
        }),
        getIssueGitIndex: async (_rp, opts) => {
          gitLinksCalls += 1;
          return {
            tags: [],
            unreleasedCommitCount: 0,
            issues: {},
            commitsBySha: {},
            echoedRules: opts?.branchRules ?? null,
          };
        },
      },
      github: {},
    });
    const { port: pPort } = await pServer.start();
    const pBase = `http://127.0.0.1:${pPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };

    try {
      const initial = await (
        await fetch(`${pBase}/api/workspace/presets?repoPath=${encodeURIComponent(pRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(initial.exists, false);
      assert.equal(initial.preset.defaultTab, 'files');

      const badRef = await fetch(`${pBase}/api/workspace/presets`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ repoPath: pRepoDir, devBranch: '-bad' }),
      });
      assert.equal(badRef.status, 400);

      const firstLinks = await (
        await fetch(`${pBase}/api/issues/git-links?repoPath=${encodeURIComponent(pRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(firstLinks.cached, false);
      assert.equal(gitLinksCalls, 1);

      const cachedLinks = await (
        await fetch(`${pBase}/api/issues/git-links?repoPath=${encodeURIComponent(pRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(cachedLinks.cached, true);
      assert.equal(gitLinksCalls, 1);

      const saveRes = await fetch(`${pBase}/api/workspace/presets`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          repoPath: pRepoDir,
          defaultTab: 'issues',
          changeScope: 'pr',
          hideTests: true,
          aiDeliveryMode: 'attach',
          devBranch: 'staging',
          mainBranch: 'prod',
        }),
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json();
      assert.equal(saved.isCustomized, true);
      assert.equal(saved.preset.devBranch, 'staging');
      assert.equal(saved.preset.mainBranch, 'prod');

      // Saving preset invalidates issueGitLinksCache and reflects new branchRules
      const afterLinks = await (
        await fetch(`${pBase}/api/issues/git-links?repoPath=${encodeURIComponent(pRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(afterLinks.cached, false);
      assert.equal(gitLinksCalls, 2);
      assert.deepEqual(afterLinks.branchRules, { devBranch: 'staging', mainBranch: 'prod' });

      const branchesRes = await (
        await fetch(`${pBase}/api/git/branches?repoPath=${encodeURIComponent(pRepoDir)}`, {
          headers,
        })
      ).json();
      assert.equal(branchesRes.available, true);
      assert.deepEqual(branchesRes.branches, ['prod', 'staging']);

      const delRes = await (
        await fetch(`${pBase}/api/workspace/presets`, {
          method: 'DELETE',
          headers,
          body: JSON.stringify({ repoPath: pRepoDir }),
        })
      ).json();
      assert.equal(delRes.exists, false);
      assert.equal(delRes.preset.defaultTab, 'files');
    } finally {
      await pServer.stop();
      rmSync(pDataDir, { recursive: true, force: true });
      rmSync(pRepoDir, { recursive: true, force: true });
    }
  });

  it('persists optional memo pinned/links fields, keeps legacy memos compatible, and checks linked file existence', async () => {
    const mDataDir = mkdtempSync(join(tmpdir(), 'sidecar-memo-links-data-'));
    const mRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-memo-links-repo-')));
    writeFileSync(join(mRepoDir, 'exists.txt'), 'hello\n');
    const mServer = createSidecarServer({
      port: 0,
      token,
      dataDir: mDataDir,
      watchGit: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: mRepoDir,
          branch: 'main',
          headSha: 'abc',
          shortSha: 'abc',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: 'owner/demo',
        }),
      },
      github: {},
    });
    const { port: mPort } = await mServer.start();
    const mBase = `http://127.0.0.1:${mPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };

    try {
      // Seed legacy memos.json without pinned or links fields
      writeFileSync(
        join(mDataDir, 'memos.json'),
        JSON.stringify({
          activeId: 'legacy-1',
          notes: [
            {
              id: 'legacy-1',
              title: '구버전 메모',
              content: '링크 없음',
              updatedAt: '2026-12-20T00:00:00.000Z',
            },
          ],
        }),
      );
      const legacyRes = await (await fetch(`${mBase}/api/memos`, { headers })).json();
      assert.equal(legacyRes.notes[0].id, 'legacy-1');
      assert.equal(legacyRes.notes[0].pinned, undefined);
      assert.equal(legacyRes.notes[0].links, undefined);

      // Invalid traversal link path rejected with 400
      const badLink = await fetch(`${mBase}/api/memos`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          activeId: 'm-1',
          notes: [
            {
              id: 'm-1',
              title: 'Bad',
              content: '',
              links: { files: [{ repoPath: mRepoDir, path: '../secret' }] },
            },
          ],
        }),
      });
      assert.equal(badLink.status, 400);

      // Valid pinned + linked memo saved and read back
      const saveRes = await fetch(`${mBase}/api/memos`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          activeId: 'm-1',
          notes: [
            {
              id: 'm-1',
              title: '연결 메모',
              content: '내용',
              pinned: true,
              links: {
                files: [
                  { repoPath: mRepoDir, path: 'exists.txt' },
                  { repoPath: mRepoDir, path: 'deleted.txt' },
                ],
                issues: [{ number: 16, repoPath: mRepoDir, remoteSlug: 'owner/demo' }],
              },
            },
            {
              id: 'm-2',
              title: '일반 메모',
              content: 'plain',
              pinned: false,
              links: { files: [], issues: [] },
            },
          ],
        }),
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json();
      assert.equal(saved.notes[0].pinned, true);
      assert.equal(saved.notes[0].links.files.length, 2);
      assert.equal(saved.notes[0].links.issues[0].number, 16);
      assert.equal('pinned' in saved.notes[1], false);
      assert.equal('links' in saved.notes[1], false);

      // Batch existence check distinguishes existing vs missing vs traversal paths
      const existsRes = await (
        await fetch(`${mBase}/api/files/check-exists`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            repoPath: mRepoDir,
            paths: ['exists.txt', 'deleted.txt', '../escape.txt'],
          }),
        })
      ).json();
      assert.deepEqual(existsRes.exists, {
        'exists.txt': true,
        'deleted.txt': false,
        '../escape.txt': false,
      });
    } finally {
      await mServer.stop();
      rmSync(mDataDir, { recursive: true, force: true });
      rmSync(mRepoDir, { recursive: true, force: true });
    }
  });

  it('runs whitelisted checks, rejects unknown scripts, supports cancellation and timeout', async () => {
    const cDataDir = mkdtempSync(join(tmpdir(), 'sidecar-checks-data-'));
    const cRepoDir = realpathSync(mkdtempSync(join(tmpdir(), 'sidecar-checks-repo-')));
    writeFileSync(
      join(cRepoDir, 'package.json'),
      JSON.stringify({
        name: 'checks-demo',
        scripts: {
          test: 'node -e "console.log(\'PASS_OK\')"',
          typecheck: 'node -e "console.error(\'TYPE_BOOM\'); process.exit(2)"',
          lint: 'node -e "setTimeout(() => console.log(\'SLOW_DONE\'), 5000)"',
          deploy: 'node -e "console.log(\'SHOULD_NOT_RUN\')"',
        },
      }),
    );

    const cServer = createSidecarServer({
      port: 0,
      token,
      dataDir: cDataDir,
      watchGit: false,
      checksRunnerOptions: { timeoutMs: 800, killGraceMs: 200 },
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: cRepoDir,
          branch: 'feat/17',
          headSha: 'abc',
          shortSha: 'abc',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: null,
        }),
      },
      github: {},
    });
    const { port: cPort } = await cServer.start();
    const cBase = `http://127.0.0.1:${cPort}`;
    const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };

    const waitForIdle = async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const st = await (
          await fetch(`${cBase}/api/checks/status?repoPath=${encodeURIComponent(cRepoDir)}`, {
            headers,
          })
        ).json();
        if (!st.activeRunId && !st.batchRunning) return st;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error('Timed out waiting for check run to settle');
    };

    try {
      const list = await (
        await fetch(`${cBase}/api/checks?repoPath=${encodeURIComponent(cRepoDir)}`, { headers })
      ).json();
      assert.deepEqual(
        list.checks.map((c) => c.id),
        ['npm:test', 'npm:typecheck', 'npm:lint'],
      );

      // Reject non-whitelisted script
      const blocked = await fetch(`${cBase}/api/checks/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir, checkId: 'npm:deploy' }),
      });
      assert.equal(blocked.status, 400);

      // Passing script
      const passStart = await fetch(`${cBase}/api/checks/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir, checkId: 'npm:test' }),
      });
      assert.equal(passStart.status, 202);
      const passDone = await waitForIdle();
      assert.equal(passDone.runsByCheckId['npm:test'].status, 'passed');
      assert.match(passDone.runsByCheckId['npm:test'].output, /PASS_OK/);

      // Failing script
      await fetch(`${cBase}/api/checks/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir, checkId: 'npm:typecheck' }),
      });
      const failDone = await waitForIdle();
      assert.equal(failDone.runsByCheckId['npm:typecheck'].status, 'failed');
      assert.equal(failDone.runsByCheckId['npm:typecheck'].exitCode, 2);
      assert.match(failDone.runsByCheckId['npm:typecheck'].output, /TYPE_BOOM/);

      // Cancel slow script
      await fetch(`${cBase}/api/checks/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir, checkId: 'npm:lint' }),
      });
      await new Promise((r) => setTimeout(r, 80));
      const cancelRes = await fetch(`${cBase}/api/checks/cancel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir }),
      });
      assert.equal(cancelRes.status, 200);
      const cancelDone = await waitForIdle();
      assert.equal(cancelDone.runsByCheckId['npm:lint'].status, 'cancelled');

      // Timeout slow script
      await fetch(`${cBase}/api/checks/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoPath: cRepoDir, checkId: 'npm:lint' }),
      });
      const timeoutDone = await waitForIdle();
      assert.equal(timeoutDone.runsByCheckId['npm:lint'].status, 'timed_out');
    } finally {
      await cServer.stop();
      rmSync(cDataDir, { recursive: true, force: true });
      rmSync(cRepoDir, { recursive: true, force: true });
    }
  });
});
