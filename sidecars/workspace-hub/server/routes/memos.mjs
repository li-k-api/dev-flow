import { join } from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../../../../src/json-file.mjs';
import { normalizeMemoLinks } from '../../../../src/memo-links.mjs';
import { isSafeId } from '../../../../src/paths.mjs';
import { readBodyJson, sendJson } from '../http.mjs';

const MAX_MEMOS_COUNT = 50;
const MAX_MEMO_CONTENT_BYTES = 512 * 1024;

export function registerMemosRoutes(router, ctx) {
  const { dataDir } = ctx;

  // Developer Memo Pad Persistence API
  router.add('GET', '/api/memos', async ({ res }) => {
    const memosPath = join(dataDir, 'memos.json');
    const saved = readJsonSafe(memosPath, null);
    if (saved && Array.isArray(saved.notes) && saved.notes.length > 0) {
      sendJson(res, 200, {
        activeId:
          typeof saved.activeId === 'string' && saved.activeId ? saved.activeId : saved.notes[0].id,
        notes: saved.notes,
      });
      return;
    }
    const initial = {
      activeId: 'memo-1',
      notes: [
        {
          id: 'memo-1',
          title: '메모 1',
          content: '',
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    sendJson(res, 200, initial);
    return;
  });

  router.add('PUT', '/api/memos', async ({ req, res }) => {
    const body = await readBodyJson(req);
    if (!Array.isArray(body.notes) || body.notes.length === 0) {
      sendJson(res, 400, { error: 'notes must be a non-empty array' });
      return;
    }
    if (body.notes.length > MAX_MEMOS_COUNT) {
      sendJson(res, 400, { error: `Maximum ${MAX_MEMOS_COUNT} memos allowed` });
      return;
    }
    const normalizedNotes = [];
    for (const item of body.notes) {
      if (!item || typeof item !== 'object') {
        sendJson(res, 400, { error: 'Invalid memo entry' });
        return;
      }
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || !isSafeId(id)) {
        sendJson(res, 400, { error: 'Invalid memo id' });
        return;
      }
      const title =
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim().slice(0, 80)
          : '제목 없음';
      const content = typeof item.content === 'string' ? item.content : '';
      if (Buffer.byteLength(content, 'utf-8') > MAX_MEMO_CONTENT_BYTES) {
        sendJson(res, 400, { error: 'Memo content exceeds 512KB limit' });
        return;
      }
      const updatedAt =
        typeof item.updatedAt === 'string' && item.updatedAt
          ? item.updatedAt
          : new Date().toISOString();
      if (item.pinned !== undefined && typeof item.pinned !== 'boolean') {
        sendJson(res, 400, { error: 'pinned must be a boolean' });
        return;
      }
      const links = normalizeMemoLinks(item.links);
      const entry = { id, title, content, updatedAt };
      if (item.pinned === true) {
        entry.pinned = true;
      }
      if (links) {
        entry.links = links;
      }
      normalizedNotes.push(entry);
    }
    const activeId =
      typeof body.activeId === 'string' && normalizedNotes.some((n) => n.id === body.activeId)
        ? body.activeId
        : normalizedNotes[0].id;
    const payload = { activeId, notes: normalizedNotes };
    writeJsonAtomic(join(dataDir, 'memos.json'), payload);
    sendJson(res, 200, { ok: true, ...payload });
    return;
  });
}
