const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Returns true when `rawHref` points to a local relative file path (not empty,
 * not a `#hash` anchor, not protocol-relative `//...`, and no URI scheme).
 */
export function isLocalRelativeAssetUrl(rawHref: string): boolean {
  const trimmed = String(rawHref ?? '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (URI_SCHEME_RE.test(trimmed)) return false;
  return true;
}

/**
 * Resolve a relative asset href against a workspace-relative base file path.
 */
export function resolveRelativeAssetPath(baseFilePath: string, assetHref: string): string {
  const cleanAsset = assetHref.split('#')[0].split('?')[0].trim();
  if (cleanAsset.startsWith('/')) {
    return cleanAsset.replace(/^\/+/, '');
  }
  const slashIdx = baseFilePath.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? baseFilePath.slice(0, slashIdx) : '';
  const combined = baseDir ? `${baseDir}/${cleanAsset}` : cleanAsset;
  const parts: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}
