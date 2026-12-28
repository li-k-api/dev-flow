import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  clearActiveRepoContext,
  getActiveRepoContext,
  setActiveRepoContext,
} from '../src/active-context.mjs';
import { readJsonSafe, writeJsonAtomic } from '../src/json-file.mjs';

describe('active context and JSON files', () => {
  let dataDir;
  let repoDir;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-data-'));
    repoDir = mkdtempSync(join(tmpdir(), 'devflow-repo-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('persists, retrieves, and clears the active repository context', () => {
    assert.equal(getActiveRepoContext({ dataDir }), null);
    setActiveRepoContext(repoDir, { dataDir, remoteSlug: 'o/r' });
    const ctx = getActiveRepoContext({ dataDir });
    assert.equal(ctx.remoteSlug, 'o/r');
    assert.ok(ctx.repoPath.endsWith(repoDir.split('/').pop()));
    clearActiveRepoContext({ dataDir });
    assert.equal(getActiveRepoContext({ dataDir }), null);
  });

  it('reads JSON safely and writes it atomically', () => {
    const file = join(dataDir, 'nested', 'value.json');
    assert.equal(readJsonSafe(file, 'fallback'), 'fallback');
    writeJsonAtomic(file, { ok: true });
    assert.deepEqual(readJsonSafe(file), { ok: true });
    assert.deepEqual(readdirSync(join(dataDir, 'nested')), ['value.json']);
    writeFileSync(file, '{broken');
    assert.equal(readJsonSafe(file, null), null);
  });
});
