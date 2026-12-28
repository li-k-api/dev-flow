import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Serves the built MCP App HTML (or dev index.html) and the plugin logo for local dev/tests. */
const __dirname = dirname(fileURLToPath(import.meta.url));
const UI_DIR = join(__dirname, '..');
const REPO_ROOT = join(UI_DIR, '..', '..');
const MCP_DIST_INDEX = join(REPO_ROOT, 'mcp-server', 'dist', 'index.html');
const WEB_INDEX = join(UI_DIR, 'web', 'index.html');

/** Serve the UI shell and logo. Returns true when it answered. */
export function serveStatic(req, res, url) {
  const method = (req.method || 'GET').toUpperCase();
  const pathname = url.pathname || '/';

  if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const htmlPath = existsSync(MCP_DIST_INDEX) ? MCP_DIST_INDEX : WEB_INDEX;
    const html = readFileSync(htmlPath, 'utf-8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return true;
  }

  if (method === 'GET' && (pathname === '/favicon.ico' || pathname === '/logo.svg')) {
    const logoPath = join(REPO_ROOT, 'assets', 'logo.svg');
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(readFileSync(logoPath, 'utf-8'));
    return true;
  }

  return false;
}
