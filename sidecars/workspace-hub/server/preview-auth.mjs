import { timingSafeEqual } from 'node:crypto';
import { hashCacheKey } from './http.mjs';

/** Who may call the API: the panel's token, or a preview key scoped to one workspace. */
export function createPreviewAuth({ token, resolveWorkspaceRoot }) {
  // HTML previews (and pages opened in the external browser) must never see the API
  // token: they load with a key that only unlocks raw files under their own workspace
  // root, so a hostile page in some repo cannot read other folders or call the API.
  function previewKeyFor(rootReal) {
    return token ? hashCacheKey(`preview:${token}:${rootReal}`).slice(0, 32) : '';
  }

  function keyMatches(given, expected) {
    if (typeof given !== 'string' || !expected || given.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  }

  /** `/api/files/raw/[_k/<key>/]<base64url root>/<path>` → its parts, or null. */
  function parseRawFileUrl(pathname) {
    let rest = pathname.slice('/api/files/raw/'.length);
    let key = null;
    if (rest.startsWith('_k/')) {
      const keyEnd = rest.indexOf('/', 3);
      if (keyEnd <= 3) return null;
      key = rest.slice(3, keyEnd);
      rest = rest.slice(keyEnd + 1);
    }
    const slashIdx = rest.indexOf('/');
    if (slashIdx <= 0) return null;
    try {
      return {
        key,
        rawRoot: Buffer.from(rest.slice(0, slashIdx), 'base64url').toString('utf-8'),
        relPath: rest
          .slice(slashIdx + 1)
          .split('/')
          .map((seg) => decodeURIComponent(seg))
          .join('/'),
      };
    } catch {
      return null;
    }
  }

  function previewKeyedUrl(rootReal, relPath, kind = 'raw') {
    const encodedRoot = Buffer.from(rootReal, 'utf-8').toString('base64url');
    const key = previewKeyFor(rootReal);
    if (kind === 'preview') {
      const qs = new URLSearchParams({ repoPath: rootReal, path: relPath });
      if (key) qs.set('k', key);
      return `/api/files/preview?${qs.toString()}`;
    }
    const encodedRel = relPath ? relPath.split('/').map(encodeURIComponent).join('/') : '';
    return key
      ? `/api/files/raw/_k/${key}/${encodedRoot}/${encodedRel}`
      : `/api/files/raw/${encodedRoot}/${encodedRel}`;
  }

  function hasValidPreviewKey(url) {
    if (!token) return false;
    let key = null;
    let rawRoot = null;
    if (url.pathname === '/api/files/preview') {
      key = url.searchParams.get('k');
      rawRoot = url.searchParams.get('repoPath');
    } else if (url.pathname.startsWith('/api/files/raw/_k/')) {
      const parsed = parseRawFileUrl(url.pathname);
      key = parsed?.key ?? null;
      rawRoot = parsed?.rawRoot ?? null;
    }
    if (!key || !rawRoot) return false;
    try {
      return keyMatches(key, previewKeyFor(resolveWorkspaceRoot(rawRoot)));
    } catch {
      return false;
    }
  }

  function validateToken(req, url) {
    if (!token) return true;
    const headerTok =
      typeof req.headers['x-sidecar-token'] === 'string'
        ? req.headers['x-sidecar-token'].trim()
        : '';
    const queryTok = url.searchParams.get('token')?.trim() || '';
    if (keyMatches(headerTok, token) || keyMatches(queryTok, token)) return true;
    return hasValidPreviewKey(url);
  }

  return { previewKeyedUrl, parseRawFileUrl, validateToken };
}
