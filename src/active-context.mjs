import { rmSync } from 'node:fs';
import { readJsonSafe, writeJsonAtomic } from './json-file.mjs';
import { canonicalPath, getActiveContextPath, resolveDataDir } from './paths.mjs';

/** Remember the workspace the panel last opened: the fallback when a request names none. */
export function setActiveRepoContext(
  repoPath,
  { dataDir = resolveDataDir(), remoteSlug = null } = {},
) {
  const payload = {
    repoPath: canonicalPath(repoPath),
    remoteSlug,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(getActiveContextPath(dataDir), payload);
  return payload;
}

export function getActiveRepoContext({ dataDir = resolveDataDir() } = {}) {
  return readJsonSafe(getActiveContextPath(dataDir), null);
}

export function clearActiveRepoContext({ dataDir = resolveDataDir() } = {}) {
  rmSync(getActiveContextPath(dataDir), { force: true });
}
