import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createSidecarServer } from '../sidecars/workspace-hub/server.mjs';

describe('issue change routes', () => {
  const token = 'issue-routes-token';
  let dataDir;
  let repoDir;
  let instance;
  let base;
  let calls;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-issue-routes-'));
    repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-issue-repo-')));
    calls = [];
    const record =
      (name, result) =>
      async (...args) => {
        calls.push([name, ...args.slice(1)]);
        return result;
      };
    instance = createSidecarServer({
      port: 0,
      token,
      dataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({ isGitRepo: true, repoPath: repoDir, remoteSlug: 'o/r' }),
      },
      github: {
        createIssue: record('create', { number: 7, title: 'New' }),
        editIssue: record('edit', { number: 3, title: 'Edited' }),
        closeIssue: record('close', { number: 3, state: 'CLOSED' }),
        reopenIssue: record('reopen', { number: 3, state: 'OPEN' }),
        commentIssue: record('comment', { url: 'https://github.com/o/r/issues/3#c1' }),
      },
    });
    base = `http://127.0.0.1:${(await instance.start()).port}`;
  });

  afterEach(async () => {
    await instance.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  const send = (method, path, body) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: repoDir, ...body }),
    });

  it('creates, edits, closes, reopens and comments with the same request/response shapes as before', async () => {
    const created = await send('POST', '/api/issues', { title: 'New', labels: ['bug'] });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { issue: { number: 7, title: 'New' } });

    const edited = await send('PATCH', '/api/issues', {
      number: 3,
      title: 'Edited',
      addLabels: ['x'],
    });
    assert.deepEqual(await edited.json(), { issue: { number: 3, title: 'Edited' } });

    const closed = await send('POST', '/api/issues/close', { number: 3 });
    assert.deepEqual(await closed.json(), { issue: { number: 3, state: 'CLOSED' } });

    const reopened = await send('POST', '/api/issues/reopen', { number: '3' });
    assert.deepEqual(await reopened.json(), { issue: { number: 3, state: 'OPEN' } });

    const commented = await send('POST', '/api/issues/comment', { number: 3, body: 'hi' });
    assert.deepEqual(await commented.json(), { url: 'https://github.com/o/r/issues/3#c1' });

    assert.deepEqual(calls, [
      ['create', { title: 'New', body: '', labels: ['bug'], repoSlug: 'o/r' }],
      [
        'edit',
        3,
        { title: 'Edited', body: undefined, addLabels: ['x'], removeLabels: [], repoSlug: 'o/r' },
      ],
      ['close', 3, { reason: 'completed', comment: '', repoSlug: 'o/r' }],
      ['reopen', 3, { comment: '', repoSlug: 'o/r' }],
      ['comment', 3, 'hi', { repoSlug: 'o/r' }],
    ]);
  });

  it('rejects a bad issue number before calling GitHub', async () => {
    for (const [method, path] of [
      ['PATCH', '/api/issues'],
      ['POST', '/api/issues/close'],
      ['POST', '/api/issues/reopen'],
      ['POST', '/api/issues/comment'],
    ]) {
      for (const number of [undefined, 0, -1, 1.5, 'abc']) {
        const res = await send(method, path, { number });
        assert.equal(res.status, 400, `${method} ${path} number=${number}`);
        assert.deepEqual(await res.json(), { error: 'Invalid issue number' });
      }
    }
    assert.deepEqual(calls, []);
  });

  it('rejects missing or blank title on POST /api/issues before calling GitHub', async () => {
    for (const title of [undefined, '', '   ']) {
      const res = await send('POST', '/api/issues', { title });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'Issue title is required' });
    }
    assert.deepEqual(calls, []);
  });
});
