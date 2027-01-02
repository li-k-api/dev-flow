import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createSidecarServer } from '../sidecars/workspace-hub/server.mjs';

// HTML previews run code from whatever repository is open. They must never get the
// API token or reach files outside their own workspace.
describe('preview isolation', () => {
  const token = 'preview-secret-token';
  let dataDir;
  let repoDir;
  let otherDir;
  let instance;
  let base;

  const encodeRoot = (p) => Buffer.from(p, 'utf-8').toString('base64url');

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-sec-data-'));
    repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-sec-repo-')));
    otherDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-sec-other-')));
    mkdirSync(join(repoDir, 'site'), { recursive: true });
    writeFileSync(
      join(repoDir, 'site', 'index.html'),
      '<html><body><script src="app.js"></script></body></html>',
    );
    writeFileSync(join(repoDir, 'site', 'app.js'), 'console.log(1);\n');
    writeFileSync(
      join(repoDir, 'logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
    );
    writeFileSync(join(otherDir, 'secret.txt'), 'top secret');

    instance = createSidecarServer({
      port: 0,
      token,
      dataDir,
      watchGit: false,
      watchAgentEvents: false,
      openExternal: async () => {},
    });
    base = `http://127.0.0.1:${(await instance.start()).port}`;
  });

  afterEach(async () => {
    await instance.stop();
    for (const dir of [dataDir, repoDir, otherDir]) rmSync(dir, { recursive: true, force: true });
  });

  it('gives the UI a token-free preview URL whose key only opens this workspace', async () => {
    const contentRes = await fetch(
      `${base}/api/files/content?repoPath=${encodeURIComponent(repoDir)}&path=site/index.html`,
      { headers: { 'X-Sidecar-Token': token } },
    );
    assert.equal(contentRes.status, 200);
    const contentJson = await contentRes.json();
    const previewUrl = contentJson.previewUrl;
    assert.ok(previewUrl.startsWith('/api/files/preview?'));
    assert.ok(!previewUrl.includes(token), 'preview URL must not carry the API token');
    assert.equal(contentJson.previewAbsoluteUrl, `${base}${previewUrl}`);
    assert.ok(contentJson.previewAbsoluteUrl.startsWith('http://127.0.0.1:'));
    assert.ok(
      !contentJson.previewAbsoluteUrl.includes(token),
      'absolute preview URL must not carry the API token',
    );
    const key = new URL(previewUrl, base).searchParams.get('k');
    assert.match(key, /^[0-9a-f]{32}$/);

    const preview = await fetch(`${base}${previewUrl}`);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('content-security-policy') || '', /^sandbox allow-scripts/);
    assert.equal(preview.headers.get('set-cookie'), null);
    const html = await preview.text();
    assert.ok(!html.includes(token));
    const baseHref = html.match(/<base href="([^"]+)"/)[1];
    assert.equal(baseHref, `/api/files/raw/_k/${key}/${encodeRoot(repoDir)}/site/`);

    // The page's own assets load (with CORS, since the page has an opaque origin)
    const asset = await fetch(`${base}${baseHref}app.js`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('access-control-allow-origin'), '*');

    // The same key does not open another folder, a wrong key opens nothing
    const otherFolder = await fetch(
      `${base}/api/files/raw/_k/${key}/${encodeRoot(otherDir)}/secret.txt`,
    );
    assert.equal(otherFolder.status, 401);
    const wrongKey = await fetch(
      `${base}/api/files/raw/_k/${'0'.repeat(32)}/${encodeRoot(repoDir)}/site/app.js`,
    );
    assert.equal(wrongKey.status, 401);
    const otherPreview = await fetch(
      `${base}/api/files/preview?repoPath=${encodeURIComponent(otherDir)}&path=secret.txt&k=${key}`,
    );
    assert.equal(otherPreview.status, 401);

    // The key is not an API token
    const api = await fetch(
      `${base}/api/files/content?repoPath=${encodeURIComponent(repoDir)}&path=site/app.js&token=${key}`,
    );
    assert.equal(api.status, 401);
  });

  it('no longer accepts a cookie, and sends no CORS headers on the API', async () => {
    const viaCookie = await fetch(
      `${base}/api/files/raw?repoPath=${encodeURIComponent(otherDir)}&path=secret.txt`,
      { headers: { Cookie: `sidecar_token=${token}` } },
    );
    assert.equal(viaCookie.status, 401);

    const state = await fetch(`${base}/api/state`, { headers: { 'X-Sidecar-Token': token } });
    assert.equal(state.headers.get('access-control-allow-origin'), null);
    const preflight = await fetch(`${base}/api/state`, { method: 'OPTIONS' });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  });

  it('serves workspace documents (HTML, SVG) sandboxed, and opens them externally with a scoped key', async () => {
    const svg = await fetch(
      `${base}/api/files/raw?repoPath=${encodeURIComponent(repoDir)}&path=logo.svg&token=${token}`,
    );
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-security-policy') || '', /^sandbox/);
    assert.equal(svg.headers.get('x-content-type-options'), 'nosniff');
    // Main-UI raw URLs (token-authenticated) get no CORS
    assert.equal(svg.headers.get('access-control-allow-origin'), null);

    const ext = await fetch(`${base}/api/files/open-external`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: repoDir, path: 'site/index.html' }),
    });
    const { url } = await ext.json();
    assert.ok(!url.includes(token));
    const opened = await fetch(url);
    assert.equal(opened.status, 200);
    assert.match(opened.headers.get('content-security-policy') || '', /^sandbox/);
  });

  it('sanitizes SVG previews and enforces a strict SHA-256 script CSP', async () => {
    const contentRes = await fetch(
      `${base}/api/files/content?repoPath=${encodeURIComponent(repoDir)}&path=logo.svg`,
      { headers: { 'X-Sidecar-Token': token } },
    );
    assert.equal(contentRes.status, 200);
    const contentJson = await contentRes.json();
    assert.equal(contentJson.previewKind, 'svg');
    assert.ok(contentJson.previewUrl?.startsWith('/api/files/preview?'));

    const svgPreview = await fetch(`${base}${contentJson.previewUrl}`);
    assert.equal(svgPreview.status, 200);
    const csp = svgPreview.headers.get('content-security-policy') || '';
    assert.match(csp, /^sandbox allow-scripts; default-src 'none'; .*script-src 'sha256-/);
    const html = await svgPreview.text();
    assert.ok(!html.includes('<script>1</script>'), 'embedded SVG script must be stripped');
  });

  it('does not write server_info.json and removes any stale legacy file on start', async () => {
    const serverInfoPath = join(dataDir, 'server_info.json');
    assert.equal(existsSync(serverInfoPath), false);

    const legacyDataDir = mkdtempSync(join(tmpdir(), 'devflow-sec-legacy-'));
    const legacyFile = join(legacyDataDir, 'server_info.json');
    writeFileSync(legacyFile, JSON.stringify({ port: 8765, token: 'old' }));
    const legacyServer = createSidecarServer({
      port: 0,
      token: 'next-token',
      dataDir: legacyDataDir,
      watchGit: false,
      watchAgentEvents: false,
    });
    try {
      await legacyServer.start();
      assert.equal(existsSync(legacyFile), false);
    } finally {
      await legacyServer.stop();
      rmSync(legacyDataDir, { recursive: true, force: true });
    }
  });

  it('serves /api/files/raw-at-ref with token auth, invalid-ref/traversal guards, and SVG sandbox CSP', async () => {
    const unauth = await fetch(
      `${base}/api/files/raw-at-ref?repoPath=${encodeURIComponent(repoDir)}&path=logo.svg&ref=HEAD`,
    );
    assert.equal(unauth.status, 401);

    const badRef = await fetch(
      `${base}/api/files/raw-at-ref?repoPath=${encodeURIComponent(repoDir)}&path=logo.svg&ref=not-a-ref`,
      { headers: { 'X-Sidecar-Token': token } },
    );
    assert.equal(badRef.status, 400);

    const traversal = await fetch(
      `${base}/api/files/raw-at-ref?repoPath=${encodeURIComponent(repoDir)}&path=../secret.txt&ref=HEAD`,
      { headers: { 'X-Sidecar-Token': token } },
    );
    assert.equal(traversal.status, 403);

    const refDataDir = mkdtempSync(join(tmpdir(), 'devflow-sec-ref-data-'));
    const refServer = createSidecarServer({
      port: 0,
      token,
      dataDir: refDataDir,
      watchGit: false,
      watchAgentEvents: false,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: repoDir,
          branch: 'main',
          headSha: 'abcdef1234567890',
          dirtyCount: 1,
        }),
        getFileAtRef: async () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      },
    });
    const refBase = `http://127.0.0.1:${(await refServer.start()).port}`;
    try {
      const svgAtRef = await fetch(
        `${refBase}/api/files/raw-at-ref?repoPath=${encodeURIComponent(repoDir)}&path=logo.svg&ref=HEAD`,
        { headers: { 'X-Sidecar-Token': token } },
      );
      assert.equal(svgAtRef.status, 200);
      assert.match(svgAtRef.headers.get('content-security-policy') || '', /^sandbox/);
      assert.equal(svgAtRef.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await refServer.stop();
      rmSync(refDataDir, { recursive: true, force: true });
    }
  });

  it('starts sidecar and Vite together via scripts/dev.mjs and proxies /api requests', async () => {
    const getFreePort = () =>
      new Promise((resolve, reject) => {
        const srv = createNetServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          srv.close((err) => (err ? reject(err) : resolve(addr.port)));
        });
      });

    const devDataDir = mkdtempSync(join(tmpdir(), 'devflow-dev-data-'));
    const devAppDataDir = mkdtempSync(join(tmpdir(), 'devflow-dev-app-'));
    const vitePort = await getFreePort();
    const child = spawn(
      process.execPath,
      ['scripts/dev.mjs', '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          DEVFLOW_PORT: '0',
          DEVFLOW_DATA_DIR: devDataDir,
          ANTIGRAVITY_APP_DATA_DIR: devAppDataDir,
        },
      },
    );

    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf-8');
    });

    try {
      const deadline = Date.now() + 15000;
      let htmlRes = null;
      let memosRes = null;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`scripts/dev.mjs exited early (${child.exitCode}): ${output}`);
        }
        try {
          const r1 = await fetch(`http://127.0.0.1:${vitePort}/`);
          const r2 = await fetch(`http://127.0.0.1:${vitePort}/api/memos`);
          if (r1.ok && r2.ok) {
            htmlRes = r1;
            memosRes = r2;
            break;
          }
        } catch {
          // Wait until both servers are listening
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      assert.ok(htmlRes, `Vite dev server did not respond in time: ${output}`);
      assert.ok(memosRes, `Vite /api proxy did not respond in time: ${output}`);
      assert.match(await htmlRes.text(), /<title>Dev Flow<\/title>/);
      const memosJson = await memosRes.json();
      assert.ok(Array.isArray(memosJson.notes));
      assert.equal(existsSync(join(devDataDir, 'server_info.json')), false);
      assert.match(output, /\[dev-flow\] sidecar listening on http:\/\/127\.0\.0\.1:\d+/);

      const exitPromise = new Promise((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      child.kill('SIGTERM');
      const exit = await exitPromise;
      assert.equal(exit.code, 0, `expected clean exit on SIGTERM, got ${JSON.stringify(exit)}`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
      rmSync(devDataDir, { recursive: true, force: true });
      rmSync(devAppDataDir, { recursive: true, force: true });
    }
  });
});
