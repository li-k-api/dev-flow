import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recordHookSessionEvent } from '../src/session-tracker.mjs';

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mcp-'));
// Empty app data folder so startup migration can't pick up the real user's Antigravity data.
const tmpAppDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mcp-app-'));
const serverProc = spawn(
  'node',
  ['mcp-server/src/server.mjs', '--plugin-root', process.cwd(), '--data-dir', tmpDataDir],
  {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: tmpAppDataDir },
  },
);

let buffer = '';
const pending = new Map();
let nextId = 1;

serverProc.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf-8');
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const msg = JSON.parse(trimmed);
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

let stderrLog = '';
serverProc.stderr.on('data', (chunk) => {
  stderrLog += chunk.toString('utf-8');
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method} (stderr: ${stderrLog})`));
    }, 8000);
    pending.set(id, {
      resolve: (res) => {
        clearTimeout(timer);
        resolve(res);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    serverProc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

function notify(method, params = {}) {
  serverProc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
}

try {
  const initRes = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke-test', version: '1.0.0' },
  });
  assert.equal(initRes.serverInfo.name, 'devflow');
  notify('notifications/initialized');

  const toolsRes = await rpc('tools/list');
  const openTool = toolsRes.tools.find((t) => t.name === 'open_dev_flow');
  assert.ok(openTool, 'open_dev_flow must be registered');
  assert.equal(openTool._meta?.ui?.resourceUri, 'ui://devflow/workbench.html');
  const eps = openTool._meta?.['com.google.antigravity/ui']?.entrypoints ?? [];
  assert.ok(
    eps.some((e) => e.type === 'aux_pane'),
    'aux_pane entrypoint required',
  );
  assert.ok(!eps.some((e) => e.type === 'global'), 'global entrypoint must be removed');

  const rpcTool = toolsRes.tools.find((t) => t.name === 'devflow_rpc');
  assert.ok(rpcTool, 'devflow_rpc must be registered');
  assert.deepEqual(rpcTool._meta?.ui?.visibility, ['app']);

  const listRes = await rpc('resources/list');
  const appResource = listRes.resources.find((r) => r.uri === 'ui://devflow/workbench.html');
  assert.ok(appResource, 'workbench resource must appear in resources/list');
  const listFrameDomains = appResource._meta?.ui?.csp?.frameDomains;
  assert.ok(Array.isArray(listFrameDomains) && listFrameDomains.length === 1);
  assert.match(listFrameDomains[0], /^http:\/\/127\.0\.0\.1:\d+$/);

  const resRead = await rpc('resources/read', { uri: 'ui://devflow/workbench.html' });
  const content = resRead.contents[0];
  assert.equal(content.mimeType, 'text/html;profile=mcp-app');
  const readFrameDomains = content._meta?.ui?.csp?.frameDomains;
  assert.deepEqual(readFrameDomains, listFrameDomains);
  const sidecarOrigin = readFrameDomains[0];
  assert.ok(
    content.text.includes('<meta name="color-scheme" content="light dark"'),
    'meta color-scheme present',
  );
  assert.ok(!content.text.includes('/preload.js'), 'preload.js stripped from single-file bundle');
  assert.ok(Buffer.byteLength(content.text, 'utf-8') < 10 * 1024 * 1024, 'HTML under 10 MiB');

  // Entrypoint call with empty {}
  const initialOpen = await rpc('tools/call', { name: 'open_dev_flow', arguments: {} });
  assert.ok(!initialOpen.isError);
  // Without a conversation from the host, the panel isn't bound to one
  assert.equal(initialOpen.structuredContent.panelConversationId, null);

  // Antigravity 2.0 sends the calling conversation in _meta: the panel opens on that
  // conversation's folder (as recorded by the session hook) and is bound to it.
  recordHookSessionEvent(
    {
      conversationId: 'conv-smoke-panel',
      workspacePaths: [process.cwd()],
      hookEventName: 'SessionStart',
    },
    { dataDir: tmpDataDir },
  );
  const boundOpen = await rpc('tools/call', {
    name: 'open_dev_flow',
    arguments: {},
    _meta: { 'antigravity.google/conversation_id': 'conv-smoke-panel' },
  });
  assert.ok(!boundOpen.isError);
  assert.equal(boundOpen.structuredContent.panelConversationId, 'conv-smoke-panel');
  assert.equal(boundOpen.structuredContent.conversationId, 'conv-smoke-panel');
  assert.equal(boundOpen.structuredContent.repoPath, realpathSync(process.cwd()));

  // Open current repo via open_dev_flow
  const repoOpen = await rpc('tools/call', {
    name: 'open_dev_flow',
    arguments: { repoPath: process.cwd(), tab: 'files' },
  });
  assert.ok(!repoOpen.isError);
  assert.equal(repoOpen.structuredContent.initialTab, 'files');
  assert.ok(repoOpen.structuredContent.repoPath);
  assert.ok(repoOpen.structuredContent.syncRevision);
  assert.equal(typeof repoOpen.structuredContent.syncRevision.gitRev, 'number');
  assert.equal(typeof repoOpen.structuredContent.syncRevision.issuesRev, 'number');
  assert.ok(repoOpen.structuredContent.workspacePreset);
  assert.equal(repoOpen.structuredContent.workspacePreset.exists, false);

  // Test workspace presets round-trip via devflow_rpc
  const savePresetRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'PUT',
      path: '/api/workspace/presets',
      body: {
        repoPath: process.cwd(),
        defaultTab: 'issues',
        changeScope: 'pr',
        hideTests: true,
        aiDeliveryMode: 'attach',
        devBranch: 'dev',
        mainBranch: 'main',
      },
    },
  });
  assert.equal(savePresetRes.structuredContent.ok, true);
  assert.equal(savePresetRes.structuredContent.data.isCustomized, true);
  assert.equal(savePresetRes.structuredContent.data.preset.defaultTab, 'issues');

  const reopenWithPreset = await rpc('tools/call', {
    name: 'open_dev_flow',
    arguments: { repoPath: process.cwd() },
  });
  assert.equal(reopenWithPreset.structuredContent.workspacePreset?.isCustomized, true);
  assert.equal(reopenWithPreset.structuredContent.workspacePreset?.preset?.defaultTab, 'issues');

  const resetPresetRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'DELETE',
      path: '/api/workspace/presets',
      body: { repoPath: process.cwd() },
    },
  });
  assert.equal(resetPresetRes.structuredContent.ok, true);
  assert.equal(resetPresetRes.structuredContent.data.isCustomized, false);

  // Test unified /api/sync via devflow_rpc
  const syncRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'GET',
      path: `/api/sync?repoPath=${encodeURIComponent(process.cwd())}&sinceGitRev=${reopenWithPreset.structuredContent.syncRevision.gitRev}&sinceIssuesRev=${reopenWithPreset.structuredContent.syncRevision.issuesRev}`,
    },
  });
  assert.equal(syncRes.structuredContent.ok, true);
  assert.equal(syncRes.structuredContent.data.changed.git, false);
  assert.equal(syncRes.structuredContent.data.changed.issues, false);

  // Test devflow_rpc endpoints
  const wsRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: { method: 'GET', path: '/api/workspaces' },
  });
  assert.equal(wsRes.structuredContent.ok, true);
  assert.ok(Array.isArray(wsRes.structuredContent.data.workspaces));
  assert.ok(wsRes.structuredContent.data.workspaces.length >= 1);

  // Test DELETE /api/workspace via devflow_rpc on a temporary workspace
  const tmpWsDir = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mcp-ws-')));
  try {
    const addWsRes = await rpc('tools/call', {
      name: 'devflow_rpc',
      arguments: {
        method: 'POST',
        path: '/api/workspace',
        body: { repoPath: tmpWsDir },
      },
    });
    assert.equal(addWsRes.structuredContent.ok, true);

    const delWsRes = await rpc('tools/call', {
      name: 'devflow_rpc',
      arguments: {
        method: 'DELETE',
        path: '/api/workspace',
        body: { repoPath: tmpWsDir },
      },
    });
    assert.equal(delWsRes.structuredContent.ok, true);
    assert.equal(delWsRes.structuredContent.data.ok, true);
    assert.equal(delWsRes.structuredContent.data.wasActive, true);
    assert.equal(
      delWsRes.structuredContent.data.workspaces.some((w) => w.repoPath === tmpWsDir),
      false,
    );
  } finally {
    await fs.rm(tmpWsDir, { recursive: true, force: true });
  }

  const treeRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'GET',
      path: `/api/files/tree?repoPath=${encodeURIComponent(process.cwd())}`,
    },
  });
  assert.equal(treeRes.structuredContent.ok, true);
  assert.ok(Array.isArray(treeRes.structuredContent.data.tree));

  const memoRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: { method: 'GET', path: '/api/memos' },
  });
  assert.equal(memoRes.structuredContent.ok, true);
  assert.ok(Array.isArray(memoRes.structuredContent.data.notes));

  // Verify /api/checks discovers safe scripts and excludes dev/fix scripts
  const checksRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'GET',
      path: `/api/checks?repoPath=${encodeURIComponent(process.cwd())}`,
    },
  });
  assert.equal(checksRes.structuredContent.ok, true);
  const checkIds = checksRes.structuredContent.data.checks.map((c) => c.id);
  assert.ok(checkIds.includes('npm:test'));
  assert.ok(checkIds.includes('npm:typecheck'));
  assert.ok(checkIds.includes('npm:check'));
  assert.ok(checkIds.includes('npm:build'));
  assert.equal(checkIds.includes('npm:dev'), false);
  assert.equal(checkIds.includes('npm:check:fix'), false);

  // Test raw dataUrl conversion
  const logoRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'GET',
      path: `/api/files/raw?repoPath=${encodeURIComponent(process.cwd())}&path=assets/logo.svg`,
      responseType: 'dataUrl',
    },
  });
  assert.equal(logoRes.structuredContent.ok, true);
  assert.ok(logoRes.structuredContent.dataUrl.startsWith('data:image/svg+xml;base64,'));

  // Test interactive SVG preview via devflow_rpc
  const svgPreviewRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'GET',
      path: `/api/files/preview?repoPath=${encodeURIComponent(process.cwd())}&path=assets/logo.svg`,
      responseType: 'text',
    },
  });
  assert.equal(svgPreviewRes.structuredContent.ok, true);
  assert.ok(svgPreviewRes.structuredContent.text.includes('data-ag-line="1"'));
  assert.ok(svgPreviewRes.structuredContent.text.includes("script-src 'sha256-"));

  // Test previewAbsoluteUrl origin matches MCP resource csp.frameDomains[0]
  const tmpPreviewRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mcp-html-'));
  try {
    await fs.writeFile(
      path.join(tmpPreviewRepo, 'index.html'),
      '<!doctype html><html><head></head><body><h1>Hello</h1></body></html>',
    );
    const htmlContentRes = await rpc('tools/call', {
      name: 'devflow_rpc',
      arguments: {
        method: 'GET',
        path: `/api/files/content?repoPath=${encodeURIComponent(tmpPreviewRepo)}&path=index.html`,
      },
    });
    assert.equal(htmlContentRes.structuredContent.ok, true);
    assert.ok(
      htmlContentRes.structuredContent.data.previewAbsoluteUrl.startsWith(
        `${sidecarOrigin}/api/files/preview?`,
      ),
      'previewAbsoluteUrl origin must match csp.frameDomains[0]',
    );
  } finally {
    await fs.rm(tmpPreviewRepo, { recursive: true, force: true });
  }

  // Test non-/api/ guard
  const badPathRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: { method: 'GET', path: '/etc/passwd' },
  });
  assert.equal(badPathRes.structuredContent.ok, false);
  assert.equal(badPathRes.structuredContent.status, 400);

  // Test ephemeral PNG capture upload via devflow_rpc and MCP resources/read
  const tinyPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const uploadCapRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'POST',
      path: '/api/captures',
      body: {
        dataUrl: `data:image/png;base64,${tinyPngB64}`,
        name: 'smoke.png',
      },
    },
  });
  assert.equal(uploadCapRes.structuredContent.ok, true);
  assert.match(
    uploadCapRes.structuredContent.data.uri,
    /^devflow:\/\/captures\/[0-9a-f]{32}\.png$/,
  );
  const readCapRes = await rpc('resources/read', {
    uri: uploadCapRes.structuredContent.data.uri,
  });
  assert.equal(readCapRes.contents[0].mimeType, 'image/png');
  assert.equal(readCapRes.contents[0].blob, tinyPngB64);

  // Test model-visible context tool: default (no memo content), memoId, includeMemoContent, branchIssueNumber
  const saveMemosRes = await rpc('tools/call', {
    name: 'devflow_rpc',
    arguments: {
      method: 'PUT',
      path: '/api/memos',
      body: {
        activeId: 'memo-2',
        notes: [
          {
            id: 'memo-1',
            title: '아이디어 메모',
            content: '첫 번째 메모 본문',
            updatedAt: '2026-12-27T00:00:00.000Z',
          },
          {
            id: 'memo-2',
            title: '작업 계획',
            content: '두 번째 메모 상세 본문',
            updatedAt: '2026-12-27T00:01:00.000Z',
          },
        ],
      },
    },
  });
  assert.equal(saveMemosRes.structuredContent.ok, true);

  const ctxRes = await rpc('tools/call', {
    name: 'devflow_get_workspace_context',
    arguments: { repoPath: process.cwd() },
  });
  const ctxJson = JSON.parse(ctxRes.content[0].text);
  assert.ok(ctxJson.git);
  assert.ok('branchIssueNumber' in ctxJson);
  assert.equal(ctxJson.activeMemoId, 'memo-2');
  assert.ok(Array.isArray(ctxJson.memos));
  assert.equal(ctxJson.memos.length, 2);
  assert.equal('content' in ctxJson.memos[0], false);
  assert.equal('content' in ctxJson.memos[1], false);
  assert.equal('memo' in ctxJson, false);

  const ctxMemoById = await rpc('tools/call', {
    name: 'devflow_get_workspace_context',
    arguments: { repoPath: process.cwd(), memoId: 'memo-2' },
  });
  const ctxMemoByIdJson = JSON.parse(ctxMemoById.content[0].text);
  assert.equal(ctxMemoByIdJson.memo?.id, 'memo-2');
  assert.equal(ctxMemoByIdJson.memo?.content, '두 번째 메모 상세 본문');
  assert.equal('content' in ctxMemoByIdJson.memos[0], false);
  assert.equal(ctxMemoByIdJson.memos[1].content, '두 번째 메모 상세 본문');

  const ctxMemoByTitle = await rpc('tools/call', {
    name: 'devflow_get_workspace_context',
    arguments: { repoPath: process.cwd(), memoId: '아이디어 메모' },
  });
  const ctxMemoByTitleJson = JSON.parse(ctxMemoByTitle.content[0].text);
  assert.equal(ctxMemoByTitleJson.memo?.id, 'memo-1');
  assert.equal(ctxMemoByTitleJson.memo?.content, '첫 번째 메모 본문');

  const ctxMemoMissing = await rpc('tools/call', {
    name: 'devflow_get_workspace_context',
    arguments: { repoPath: process.cwd(), memoId: 'missing-id' },
  });
  const ctxMemoMissingJson = JSON.parse(ctxMemoMissing.content[0].text);
  assert.equal(ctxMemoMissingJson.memo, null);

  const ctxAllMemos = await rpc('tools/call', {
    name: 'devflow_get_workspace_context',
    arguments: { repoPath: process.cwd(), includeMemoContent: true },
  });
  const ctxAllMemosJson = JSON.parse(ctxAllMemos.content[0].text);
  assert.equal(ctxAllMemosJson.memos[0].content, '첫 번째 메모 본문');
  assert.equal(ctxAllMemosJson.memos[1].content, '두 번째 메모 상세 본문');

  const tmpGitDir = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mcp-branch-')));
  try {
    execFileSync('git', ['init'], { cwd: tmpGitDir, stdio: 'ignore' });
    execFileSync('git', ['checkout', '-b', 'feat/#61-memo-context'], {
      cwd: tmpGitDir,
      stdio: 'ignore',
    });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-m',
        'init',
      ],
      { cwd: tmpGitDir, stdio: 'ignore' },
    );
    const branchCtxRes = await rpc('tools/call', {
      name: 'devflow_get_workspace_context',
      arguments: { repoPath: tmpGitDir },
    });
    const branchCtxJson = JSON.parse(branchCtxRes.content[0].text);
    assert.equal(branchCtxJson.git?.branch, 'feat/#61-memo-context');
    assert.equal(branchCtxJson.branchIssueNumber, 61);

    // Link a pinned memo to issue #61 and verify branchLinkedMemos surfaces in context
    await rpc('tools/call', {
      name: 'devflow_rpc',
      arguments: {
        method: 'PUT',
        path: '/api/memos',
        body: {
          activeId: 'memo-linked',
          notes: [
            {
              id: 'memo-linked',
              title: '이슈 61 메모',
              content: '핵심 설계 노트',
              pinned: true,
              links: {
                issues: [{ number: 61, repoPath: tmpGitDir, titleSnapshot: 'Memo Context' }],
                files: [{ repoPath: tmpGitDir, path: 'README.md' }],
              },
              updatedAt: '2026-12-29T00:00:00.000Z',
            },
          ],
        },
      },
    });
    const linkedCtxRes = await rpc('tools/call', {
      name: 'devflow_get_workspace_context',
      arguments: { repoPath: tmpGitDir },
    });
    const linkedCtxJson = JSON.parse(linkedCtxRes.content[0].text);
    assert.equal(linkedCtxJson.memos[0].pinned, true);
    assert.equal(linkedCtxJson.memos[0].links?.issues?.[0]?.number, 61);
    assert.equal(linkedCtxJson.branchLinkedMemos?.length, 1);
    assert.equal(linkedCtxJson.branchLinkedMemos[0].id, 'memo-linked');
  } finally {
    await fs.rm(tmpGitDir, { recursive: true, force: true });
  }

  console.log('Dev Flow MCP smoke test PASSED (all assertions green)');
} finally {
  serverProc.kill();
  await fs.rm(tmpDataDir, { recursive: true, force: true });
  await fs.rm(tmpAppDataDir, { recursive: true, force: true });
}
