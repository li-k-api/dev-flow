import { execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createAgentEventWatcher } from '../../src/agent-events.mjs';
import { gitClient } from '../../src/git.mjs';
import { createGitWatcherManager } from '../../src/git-watcher.mjs';
import { githubClient } from '../../src/github.mjs';
import { resolveAppDataDir, resolveDataDir } from '../../src/paths.mjs';
import { createAgentRefresh } from './server/agent-refresh.mjs';
import { createChecksRunner } from './server/checks-runner.mjs';
import { createEventHub } from './server/events.mjs';
import { sendJson } from './server/http.mjs';
import { createIssuesCache } from './server/issues-cache.mjs';
import { createPreviewAuth } from './server/preview-auth.mjs';
import { createRepoContext } from './server/repo-context.mjs';
import { createRouter } from './server/router.mjs';
import { registerCapturesRoutes } from './server/routes/captures.mjs';
import { registerChecksRoutes } from './server/routes/checks.mjs';
import { registerFilesRoutes } from './server/routes/files.mjs';
import { registerGitRoutes } from './server/routes/git.mjs';
import { registerIssuesRoutes } from './server/routes/issues.mjs';
import { registerMemosRoutes } from './server/routes/memos.mjs';
import { registerWorkspaceRoutes } from './server/routes/workspace.mjs';
import { serveStatic } from './server/static.mjs';
import { createSyncState } from './server/sync-state.mjs';
import { createWorkspaceRootResolver } from './server/workspace-files.mjs';

const execFileAsync = promisify(execFile);

async function openExternalUrl(targetUrl) {
  if (process.platform === 'darwin') {
    await execFileAsync('open', [targetUrl], { timeout: 10000 });
  } else if (process.platform === 'win32') {
    await execFileAsync('cmd', ['/c', 'start', '', targetUrl], { timeout: 10000 });
  } else {
    await execFileAsync('xdg-open', [targetUrl], { timeout: 10000 });
  }
}

/**
 * The Dev Flow internal HTTP & loopback API server.
 * Serves the MCP App routes and local dev (`npm run dev`) HTTP endpoints on 127.0.0.1.
 */
export function createSidecarServer(options = {}) {
  const dataDir = options.dataDir ?? resolveDataDir();
  const appDataDir = options.appDataDir ?? resolveAppDataDir();
  const token = options.token !== undefined ? options.token : (process.env.DEVFLOW_TOKEN ?? '');
  const requestedPort =
    options.port !== undefined ? options.port : Number(process.env.DEVFLOW_PORT || 8765);
  const git = options.git ?? gitClient;
  const github = options.github ?? githubClient;
  const openExternal = options.openExternal ?? openExternalUrl;
  const watchGit = options.watchGit !== false;
  const gitWatchDebounceMs = options.gitWatchDebounceMs ?? 300;
  const watchAgentEvents = options.watchAgentEvents !== false;
  const agentEventDebounceMs = options.agentEventDebounceMs ?? 400;
  const now = options.now ?? Date.now;

  mkdirSync(dataDir, { recursive: true });
  // Issue ↔ commit links and file blame results depend on git state, so they are dropped with the git cache.
  const issueGitLinksCache = new Map();
  const fileBlameCache = new Map();

  const { resolveRepoContext, invalidateGitContextCache, getWorkspaceWorkingTreeStatus } =
    createRepoContext({
      git,
      dataDir,
      appDataDir,
      now,
      onInvalidate: () => {
        issueGitLinksCache.clear();
        fileBlameCache.clear();
      },
    });

  let broadcastGitChangedRef = () => {};
  const gitWatcher = watchGit
    ? createGitWatcherManager({
        debounceMs: gitWatchDebounceMs,
        onChange: (payload) => broadcastGitChangedRef(payload),
      })
    : null;
  const syncState = createSyncState({ gitWatcher, now });

  const { broadcastEvent, broadcastRepoState, broadcastGitChanged } = createEventHub({
    resolveRepoContext,
    invalidateGitContextCache,
    syncState,
  });
  broadcastGitChangedRef = broadcastGitChanged;

  const issues = createIssuesCache({ dataDir, github, now, broadcastEvent });
  const checksRunner = createChecksRunner({ now, ...(options.checksRunnerOptions || {}) });
  const resolveWorkspaceRoot = createWorkspaceRootResolver(dataDir);
  const { previewKeyedUrl, parseRawFileUrl, validateToken } = createPreviewAuth({
    token,
    resolveWorkspaceRoot,
  });

  const agentRefresh = createAgentRefresh({
    resolveRepoContext,
    invalidateIssuesCache: issues.invalidateIssuesCache,
    issueGitLinksCache,
    broadcastEvent,
    broadcastGitChanged,
    agentEventDebounceMs,
    appDataDir,
  });
  const agentEventWatcher = watchAgentEvents
    ? createAgentEventWatcher({ dataDir, onEvent: agentRefresh.handleAgentEvent, now })
    : null;

  let server = null;
  const getPort = () => {
    const addr = server?.address();
    return typeof addr === 'object' && addr ? addr.port : requestedPort;
  };

  const ctx = {
    dataDir,
    appDataDir,
    now,
    git,
    github,
    openExternal,
    getPort,
    gitWatcher,
    syncState,
    broadcastEvent,
    resolveRepoContext,
    invalidateGitContextCache,
    getWorkspaceWorkingTreeStatus,
    resolveWorkspaceRoot,
    previewKeyedUrl,
    parseRawFileUrl,
    issueGitLinksCache,
    fileBlameCache,
    checksRunner,
    ...issues,
  };

  // Order matters only where paths overlap; it follows the original if-chain.
  const router = createRouter();
  registerWorkspaceRoutes(router, ctx);
  registerFilesRoutes(router, ctx);
  registerCapturesRoutes(router, ctx);
  registerChecksRoutes(router, ctx);
  registerGitRoutes(router, ctx);
  registerIssuesRoutes(router, ctx);
  registerMemosRoutes(router, ctx);

  server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname || '/';

    // No CORS headers: the UI only calls its own origin, and other sites must not read
    // these responses (even when the sidecar runs without a token during development).
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (serveStatic(req, res, url)) return;

    if (!validateToken(req, url)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }

    try {
      const handler = router.find(method, pathname);
      if (!handler) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      await handler({ req, res, url, pathname });
    } catch (err) {
      const status = typeof err?.status === 'number' ? err.status : 500;
      sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  async function start() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedPort, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const port = getPort();
    agentEventWatcher?.start();
    try {
      rmSync(join(dataDir, 'server_info.json'), { force: true });
    } catch {
      // Ignore cleanup failures for legacy server_info.json
    }
    return { port };
  }

  async function stop() {
    checksRunner.disposeAll();
    syncState.close();
    gitWatcher?.closeAll();
    agentEventWatcher?.close();
    agentRefresh.close();
    await new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }

  return { server, start, stop, broadcastRepoState, syncState };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const instance = createSidecarServer();
  const handleShutdown = () => {
    instance.stop().finally(() => process.exit(0));
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
  instance.start().then(({ port }) => {
    console.error(`[dev-flow] sidecar listening on 127.0.0.1:${port}`);
  });
}
