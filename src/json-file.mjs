import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Read a JSON file, or return `fallback` when it is missing, empty or malformed. */
export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf-8').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** Write JSON through a temp file and rename, so readers never see a half-written file. */
export function writeJsonAtomic(filePath, value, mode = 0o644) {
  mkdirSync(dirname(filePath), { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf-8', mode });
    renameSync(tmpPath, filePath);
  } finally {
    rmSync(tmpPath, { force: true });
  }
}
