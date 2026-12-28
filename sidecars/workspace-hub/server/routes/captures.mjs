import crypto from 'node:crypto';
import { readBodyJson, sendJson } from '../http.mjs';

const MAX_CAPTURE_ENTRIES = 20;
const CAPTURE_TTL_MS = 30 * 60 * 1000;
const MAX_CAPTURE_BYTES = 384 * 1024;
const PNG_DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/;
const CAPTURE_ID_RE = /^[0-9a-f]{32}$/;

/**
 * Ephemeral in-memory LRU store for element picker PNG captures.
 * Nothing is written to disk; entries expire automatically after 30 minutes.
 */
export function registerCapturesRoutes(router, ctx) {
  const now = ctx?.now ?? Date.now;
  const store = new Map();

  function pruneExpired() {
    const ts = now();
    for (const [key, entry] of store.entries()) {
      if (ts - entry.createdAt > CAPTURE_TTL_MS) {
        store.delete(key);
      }
    }
  }

  router.add('POST', '/api/captures', async ({ req, res }) => {
    const body = await readBodyJson(req, 768 * 1024);
    const rawDataUrl = typeof body?.dataUrl === 'string' ? body.dataUrl.trim() : '';
    const match = PNG_DATA_URL_RE.exec(rawDataUrl);
    if (!match) {
      sendJson(res, 400, { error: 'Only PNG data URLs are supported' });
      return;
    }
    const base64Clean = match[1].replace(/\s+/g, '');
    const buf = Buffer.from(base64Clean, 'base64');
    if (buf.byteLength === 0 || buf.byteLength > MAX_CAPTURE_BYTES) {
      sendJson(res, 413, { error: 'Capture exceeds 384 KiB limit' });
      return;
    }

    pruneExpired();
    if (store.size >= MAX_CAPTURE_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }

    const id = crypto.randomBytes(16).toString('hex');
    const name =
      typeof body?.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 80)
        : `capture-${id.slice(0, 8)}.png`;
    store.set(id, {
      buf,
      base64: base64Clean,
      mimeType: 'image/png',
      name,
      createdAt: now(),
    });

    sendJson(res, 201, {
      id,
      uri: `devflow://captures/${id}.png`,
      name,
      mimeType: 'image/png',
      size: buf.byteLength,
    });
  });

  router.add(
    'GET',
    (p) => p.startsWith('/api/captures/'),
    async ({ res, pathname }) => {
      pruneExpired();
      const rawId = pathname.slice('/api/captures/'.length).replace(/\.png$/i, '');
      if (!CAPTURE_ID_RE.test(rawId)) {
        sendJson(res, 400, { error: 'Invalid capture id' });
        return;
      }
      const entry = store.get(rawId);
      if (!entry) {
        sendJson(res, 404, { error: 'Capture not found or expired' });
        return;
      }
      // Refresh LRU order
      store.delete(rawId);
      store.set(rawId, entry);
      res.writeHead(200, {
        'Content-Type': entry.mimeType,
        'Cache-Control': 'no-store',
        'Content-Length': String(entry.buf.byteLength),
      });
      res.end(entry.buf);
    },
  );
}
