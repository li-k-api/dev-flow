import { readBodyJson, sendJson } from '../http.mjs';

export function registerChecksRoutes(router, ctx) {
  const { checksRunner, resolveWorkspaceRoot } = ctx;

  router.add('GET', '/api/checks', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    sendJson(res, 200, checksRunner.getWorkspaceState(rootReal));
    return;
  });

  router.add('GET', '/api/checks/status', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    sendJson(res, 200, checksRunner.getStatus(rootReal));
    return;
  });

  router.add('POST', '/api/checks/run', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rootReal = resolveWorkspaceRoot(body?.repoPath);
    if (body?.runAll === true) {
      const state = checksRunner.startAllPrimary(rootReal);
      sendJson(res, 202, state);
      return;
    }
    const checkId = typeof body?.checkId === 'string' ? body.checkId.trim() : '';
    if (!checkId) {
      sendJson(res, 400, { error: 'checkId or runAll is required' });
      return;
    }
    const state = checksRunner.startCheck(rootReal, checkId);
    sendJson(res, 202, state);
    return;
  });

  router.add('POST', '/api/checks/cancel', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rootReal = resolveWorkspaceRoot(body?.repoPath);
    const runId = typeof body?.runId === 'string' && body.runId.trim() ? body.runId.trim() : null;
    sendJson(res, 200, checksRunner.cancel(rootReal, runId));
    return;
  });
}
