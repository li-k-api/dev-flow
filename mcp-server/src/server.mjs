import crypto from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createSidecarServer } from '../../sidecars/workspace-hub/server.mjs';
import { extractIssueNumberFromBranch } from '../../src/issue-links.mjs';
import { findMemosForIssue } from '../../src/memo-links.mjs';
import { resolveDataDir } from '../../src/paths.mjs';

const APP_URI = 'ui://devflow/workbench.html';
const MAX_DATA_URL_BYTES = 4 * 1024 * 1024;

function parseCliArgs(argv) {
  const selfDir = dirname(fileURLToPath(import.meta.url));
  const inferredRoot = resolve(selfDir, '../..');
  let pluginRoot = process.env.PLUGIN_ROOT || inferredRoot;
  let dataDir = process.env.PLUGIN_DATA || '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--plugin-root=')) {
      pluginRoot = arg.slice('--plugin-root='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    }
  }

  const resolvedRoot = existsSync(pluginRoot) ? realpathSync(pluginRoot) : resolve(pluginRoot);
  const resolvedDataDir = dataDir ? resolve(dataDir) : resolveDataDir();
  return {
    pluginRoot: resolvedRoot,
    dataDir: resolvedDataDir,
  };
}

/** Where Antigravity 2.0 puts the calling conversation's ID in a tool call's _meta. */
const ANTIGRAVITY_CONVERSATION_META_KEY = 'antigravity.google/conversation_id';

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

let cachedAppHtml = null;

function loadAppHtml(pluginRoot) {
  const overridePath = process.env.DEVFLOW_APP_HTML?.trim();
  const candidates = [overridePath, join(pluginRoot, 'mcp-server', 'dist', 'index.html')].filter(
    Boolean,
  );

  for (const htmlPath of candidates) {
    if (existsSync(htmlPath)) {
      const st = statSync(htmlPath);
      if (
        cachedAppHtml &&
        cachedAppHtml.path === htmlPath &&
        cachedAppHtml.mtimeMs === st.mtimeMs &&
        cachedAppHtml.size === st.size
      ) {
        return cachedAppHtml.html;
      }
      const html = readFileSync(htmlPath, 'utf-8');
      cachedAppHtml = { path: htmlPath, mtimeMs: st.mtimeMs, size: st.size, html };
      return html;
    }
  }

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light dark" />
    <title>Dev Flow</title>
  </head>
  <body style="font-family: system-ui, sans-serif; padding: 24px;">
    <h2>Dev Flow UI 번들이 빌드되지 않았습니다.</h2>
    <p>플러그인 루트에서 <code>npm run build:mcp-app</code>을 실행한 뒤 다시 열어주세요.</p>
  </body>
</html>`;
}

async function main() {
  const { pluginRoot, dataDir } = parseCliArgs(process.argv.slice(2));

  const loopbackToken = crypto.randomBytes(24).toString('hex');
  const internalServer = createSidecarServer({
    dataDir,
    port: 0,
    token: loopbackToken,
    watchGit: true,
  });

  const { port } = await internalServer.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  const shutdown = () => {
    internalServer.stop().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);

  async function callLoopback(method, apiPath, body) {
    if (typeof apiPath !== 'string' || !apiPath.startsWith('/api/')) {
      return {
        ok: false,
        status: 400,
        contentType: 'application/json',
        data: { error: 'RPC path must start with /api/' },
      };
    }

    const headers = {
      'x-sidecar-token': loopbackToken,
    };
    const init = { method, headers };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    const res = await fetch(`${baseUrl}${apiPath}`, init);
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    return { res, contentType };
  }

  async function callLoopbackJson(method, apiPath, body) {
    const out = await callLoopback(method, apiPath, body);
    if ('data' in out) return out;
    const text = await out.res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return {
      ok: out.res.ok,
      status: out.res.status,
      contentType: out.contentType,
      data,
    };
  }

  const server = new McpServer({
    name: 'devflow',
    version: '0.1.0',
  });

  const appUiMeta = {
    prefersBorder: false,
    csp: {
      frameDomains: [baseUrl],
    },
  };

  registerAppResource(
    server,
    'Dev Flow Workbench UI',
    APP_URI,
    {
      description: 'Dev Flow auxiliary workbench UI bundle',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: appUiMeta,
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(pluginRoot),
          _meta: {
            ui: appUiMeta,
          },
        },
      ],
    }),
  );

  // Temporary PNG captures from the HTML/SVG element picker (in-memory on loopback sidecar).
  server.registerResource(
    'Dev Flow Element Capture',
    new ResourceTemplate('devflow://captures/{id}.png', { list: undefined }),
    {
      description: 'HTML/SVG element picker preview capture image',
      mimeType: 'image/png',
    },
    async (uri, variables) => {
      const id = typeof variables.id === 'string' ? variables.id : '';
      if (!/^[0-9a-f]{32}$/.test(id)) {
        throw new Error('Invalid capture resource id');
      }
      const out = await callLoopback('GET', `/api/captures/${id}`);
      if ('data' in out || !out.res.ok) {
        throw new Error('Capture not found or expired');
      }
      const buf = Buffer.from(await out.res.arrayBuffer());
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'image/png',
            blob: buf.toString('base64'),
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    'open_dev_flow',
    {
      title: 'Dev Flow',
      description:
        'Dev Flow 워크벤치를 엽니다. 파일 탐색기, Git 변경/그래프, GitHub 이슈, 메모를 확인하고 전환할 수 있습니다.',
      inputSchema: z.object({
        repoPath: z
          .string()
          .optional()
          .describe('열고 싶은 로컬 Git 저장소 또는 워크스페이스 경로'),
        tab: z
          .enum(['files', 'issues', 'git-graph', 'memo'])
          .optional()
          .describe('초기 활성화할 탭'),
        conversationId: z.string().optional().describe('연결할 Antigravity 대화 세션 ID'),
      }),
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'aux_pane', title: 'Dev Flow' }],
        },
      },
    },
    async (args, extra) => {
      // The conversation this panel was opened from. Antigravity 2.0 sends it in the tool
      // call's _meta; an explicit argument or a generic _meta.conversationId also count.
      const explicitConvId = firstNonEmptyString(
        args?.conversationId,
        extra?._meta?.[ANTIGRAVITY_CONVERSATION_META_KEY],
        extra?._meta?.conversationId,
      );

      const usageQs = new URLSearchParams({
        mode: explicitConvId ? 'pinned' : 'auto',
      });
      if (explicitConvId) usageQs.set('conversationId', explicitConvId);
      const usageRes = await callLoopbackJson('GET', `/api/usage?${usageQs.toString()}`);
      const activeSession = usageRes.ok ? (usageRes.data?.activeSession ?? null) : null;

      let stateData = null;
      const requestedRepoPath =
        typeof args?.repoPath === 'string' && args.repoPath.trim()
          ? args.repoPath.trim()
          : activeSession?.primaryWorkspace && existsSync(activeSession.primaryWorkspace)
            ? activeSession.primaryWorkspace
            : null;

      if (requestedRepoPath) {
        const wsRes = await callLoopbackJson('POST', '/api/workspace', {
          repoPath: requestedRepoPath,
        });
        if (wsRes.ok) {
          stateData = wsRes.data;
        }
      }
      if (!stateData) {
        const stRes = await callLoopbackJson('GET', '/api/state');
        stateData = stRes.ok ? stRes.data : { git: { isGitRepo: false, repoPath: null } };
      }

      const wsListRes = await callLoopbackJson('GET', '/api/workspaces');
      const workspaces = wsListRes.ok ? (wsListRes.data.workspaces ?? []) : [];
      const activeRepoPath = stateData?.git?.repoPath || wsListRes.data?.activeRepoPath || null;

      let workspacePreset = null;
      if (activeRepoPath) {
        const presetRes = await callLoopbackJson(
          'GET',
          `/api/workspace/presets?repoPath=${encodeURIComponent(activeRepoPath)}`,
        );
        if (presetRes.ok) {
          workspacePreset = presetRes.data;
        }
        internalServer.syncState.recordGitInfo(activeRepoPath, stateData?.git ?? null);
        internalServer.syncState.touchWatchLease(activeRepoPath, stateData?.git ?? null);
      }
      const syncSnapshot = internalServer.syncState.getSnapshot({
        repoPath: activeRepoPath,
        remoteSlug: stateData?.git?.remoteSlug ?? null,
      });

      const summary = activeRepoPath
        ? `Dev Flow가 열렸습니다. 활성 워크스페이스: ${activeRepoPath}${
            stateData?.git?.branch ? ` (브랜치: ${stateData.git.branch})` : ''
          }`
        : 'Dev Flow가 열렸습니다. 상단 워크스페이스 선택기에서 로컬 저장소를 선택하거나 경로를 입력하세요.';

      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: {
          repoPath: activeRepoPath,
          git: stateData?.git ?? null,
          workspaces,
          workspacePreset,
          initialTab: args?.tab ?? null,
          conversationId: explicitConvId || activeSession?.conversationId || null,
          // Set only when we know which conversation owns this panel; the panel then
          // follows that conversation's folder instead of whichever agent ran last.
          panelConversationId: explicitConvId,
          activeSession,
          syncRevision: {
            gitRev: syncSnapshot.gitRev,
            issuesRev: syncSnapshot.issuesRev,
          },
        },
      };
    },
  );

  registerAppTool(
    server,
    'devflow_rpc',
    {
      title: 'Dev Flow Internal RPC',
      description: 'Internal RPC bridge for the Dev Flow MCP App UI.',
      inputSchema: z.object({
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
        path: z.string(),
        body: z.unknown().optional(),
        responseType: z.enum(['json', 'text', 'dataUrl']).optional(),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
      },
    },
    async ({ method, path: apiPath, body, responseType = 'json' }) => {
      const out = await callLoopback(method, apiPath, body);
      if ('data' in out) {
        return {
          content: [{ type: 'text', text: JSON.stringify(out.data) }],
          structuredContent: { ok: false, status: out.status, data: out.data },
        };
      }

      if (responseType === 'dataUrl') {
        const buf = Buffer.from(await out.res.arrayBuffer());
        if (!out.res.ok) {
          return {
            content: [{ type: 'text', text: `HTTP ${out.res.status}` }],
            structuredContent: {
              ok: false,
              status: out.res.status,
              data: { error: buf.toString('utf-8') || `HTTP ${out.res.status}` },
            },
          };
        }
        if (buf.byteLength > MAX_DATA_URL_BYTES) {
          return {
            content: [{ type: 'text', text: 'File too large for inline preview (> 4 MiB)' }],
            structuredContent: {
              ok: false,
              status: 413,
              data: { error: '인라인 미리보기 용량 제한(4 MiB)을 초과했습니다.' },
            },
          };
        }
        const mime = out.contentType.split(';')[0].trim() || 'application/octet-stream';
        const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, status: out.res.status, contentType: mime, dataUrl },
        };
      }

      if (responseType === 'text') {
        const text = await out.res.text();
        return {
          content: [{ type: 'text', text: out.res.ok ? 'ok' : text }],
          structuredContent: {
            ok: out.res.ok,
            status: out.res.status,
            contentType: out.contentType,
            text,
          },
        };
      }

      const text = await out.res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return {
        content: [{ type: 'text', text: out.res.ok ? 'ok' : JSON.stringify(data) }],
        structuredContent: { ok: out.res.ok, status: out.res.status, data },
      };
    },
  );

  server.registerTool(
    'devflow_get_workspace_context',
    {
      title: 'Get Dev Flow Workspace Context',
      description:
        '현재 Dev Flow에 연결된 활성 저장소, Git 상태, 현재 브랜치 연결 이슈 번호(branchIssueNumber), 저장된 메모 목록(memoId 또는 includeMemoContent 지정 시 메모 본문 포함)을 조회합니다.',
      inputSchema: z.object({
        repoPath: z
          .string()
          .optional()
          .describe('조회할 로컬 Git 저장소 또는 워크스페이스 경로 (생략 시 활성 워크스페이스)'),
        memoId: z.string().optional().describe('본문(content)을 조회할 특정 메모의 ID 또는 제목'),
        includeMemoContent: z
          .boolean()
          .optional()
          .describe('true이면 저장된 모든 메모 항목에 본문(content)을 포함합니다'),
      }),
    },
    async ({ repoPath, memoId, includeMemoContent }) => {
      const qs = repoPath ? `?repoPath=${encodeURIComponent(repoPath)}` : '';
      const [stateRes, memosRes, wsRes, presetRes] = await Promise.all([
        callLoopbackJson('GET', `/api/state${qs}`),
        callLoopbackJson('GET', '/api/memos'),
        callLoopbackJson('GET', '/api/workspaces'),
        callLoopbackJson('GET', `/api/workspace/presets${qs}`),
      ]);
      const git = stateRes.data?.git ?? null;
      const workspacePreset = presetRes.ok ? presetRes.data : null;
      const branchRules = workspacePreset?.preset
        ? {
            devBranch: workspacePreset.preset.devBranch ?? null,
            mainBranch: workspacePreset.preset.mainBranch ?? null,
          }
        : null;
      const branchIssueNumber = extractIssueNumberFromBranch(git?.branch, { branchRules });
      const rawNotes = Array.isArray(memosRes.data?.notes) ? memosRes.data.notes : [];
      const activeMemoId =
        typeof memosRes.data?.activeId === 'string' && memosRes.data.activeId
          ? memosRes.data.activeId
          : (rawNotes[0]?.id ?? null);
      const requestedMemoKey = typeof memoId === 'string' ? memoId.trim() : '';
      const matchedNote = requestedMemoKey
        ? (rawNotes.find((n) => n?.id === requestedMemoKey) ??
          rawNotes.find(
            (n) =>
              typeof n?.title === 'string' &&
              n.title.trim().toLowerCase() === requestedMemoKey.toLowerCase(),
          ) ??
          null)
        : null;
      const notes = rawNotes.map((n) => {
        const base = { id: n.id, title: n.title, updatedAt: n.updatedAt };
        if (n.pinned === true) base.pinned = true;
        if (n.links && typeof n.links === 'object') base.links = n.links;
        if (includeMemoContent || (matchedNote !== null && n.id === matchedNote.id)) {
          return { ...base, content: typeof n.content === 'string' ? n.content : '' };
        }
        return base;
      });
      const payload = {
        git,
        branchIssueNumber,
        workspacePreset,
        workspaces: wsRes.data?.workspaces ?? [],
        activeMemoId,
        memos: notes,
      };
      if (branchIssueNumber !== null) {
        const linked = findMemosForIssue(rawNotes, {
          repoPath: git?.repoPath,
          remoteSlug: git?.remoteSlug,
          issueNumber: branchIssueNumber,
        });
        if (linked.length > 0) {
          payload.branchLinkedMemos = linked.map((n) => {
            const entry = { id: n.id, title: n.title, updatedAt: n.updatedAt };
            if (n.pinned === true) entry.pinned = true;
            if (n.links && typeof n.links === 'object') entry.links = n.links;
            if (includeMemoContent) {
              entry.content = typeof n.content === 'string' ? n.content : '';
            }
            return entry;
          });
        }
      }
      if (requestedMemoKey) {
        payload.memo = matchedNote
          ? {
              id: matchedNote.id,
              title: matchedNote.title,
              content: typeof matchedNote.content === 'string' ? matchedNote.content : '',
              updatedAt: matchedNote.updatedAt,
              ...(matchedNote.pinned === true ? { pinned: true } : {}),
              ...(matchedNote.links && typeof matchedNote.links === 'object'
                ? { links: matchedNote.links }
                : {}),
            }
          : null;
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[devflow-mcp] fatal:', err);
  process.exit(1);
});
