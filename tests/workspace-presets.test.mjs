import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  DEFAULT_WORKSPACE_PRESET,
  getBranchRulesCacheKey,
  getWorkspacePreset,
  normalizeBranchRuleName,
  resetWorkspacePreset,
  resolveEffectiveBranchRules,
  saveWorkspacePreset,
  validateWorkspacePresetPatch,
} from '../src/workspace-presets.mjs';

describe('workspace-presets helpers', () => {
  let dataDir;
  let workspaceDir;
  let subRepoDir;
  let otherDir;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'df-presets-data-'));
    workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), 'df-presets-ws-')));
    subRepoDir = join(workspaceDir, 'packages', 'api');
    mkdirSync(subRepoDir, { recursive: true });
    otherDir = realpathSync(mkdtempSync(join(tmpdir(), 'df-presets-other-')));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
    rmSync(otherDir, { recursive: true, force: true });
  });

  it('returns default unset preset when no configuration is saved', () => {
    const res = getWorkspacePreset(workspaceDir, { dataDir });
    assert.equal(res.exists, false);
    assert.equal(res.isCustomized, false);
    assert.equal(res.repoPath, workspaceDir);
    assert.deepEqual(res.preset, DEFAULT_WORKSPACE_PRESET);
    assert.equal(res.updatedAt, null);
  });

  it('validates branch rule names and preset enum fields strictly', () => {
    assert.equal(normalizeBranchRuleName(null), null);
    assert.equal(normalizeBranchRuleName('   '), null);
    assert.equal(normalizeBranchRuleName('refs/heads/release/2.0'), 'release/2.0');
    assert.equal(normalizeBranchRuleName('  staging  '), 'staging');

    assert.throws(() => normalizeBranchRuleName('-bad'), { status: 400 });
    assert.throws(() => normalizeBranchRuleName('bad..ref'), { status: 400 });
    assert.throws(() => normalizeBranchRuleName('bad ref'), { status: 400 });

    assert.throws(() => validateWorkspacePresetPatch({ defaultTab: 'unknown' }), { status: 400 });
    assert.throws(() => validateWorkspacePresetPatch({ changeScope: 'staged' }), { status: 400 });
    assert.throws(() => validateWorkspacePresetPatch({ hideTests: 'yes' }), { status: 400 });
    assert.throws(() => validateWorkspacePresetPatch({ aiDeliveryMode: 'email' }), {
      status: 400,
    });
  });

  it('saves, reads, isolates by workspace, and resets presets atomically', () => {
    const saved = saveWorkspacePreset(
      workspaceDir,
      {
        defaultTab: 'issues',
        changeScope: 'pr',
        hideTests: true,
        aiDeliveryMode: 'attach',
        devBranch: 'refs/heads/staging',
        mainBranch: 'prod',
      },
      { dataDir },
    );
    assert.equal(saved.exists, true);
    assert.equal(saved.isCustomized, true);
    assert.deepEqual(saved.preset, {
      defaultTab: 'issues',
      changeScope: 'pr',
      hideTests: true,
      aiDeliveryMode: 'attach',
      devBranch: 'staging',
      mainBranch: 'prod',
    });
    assert.ok(saved.updatedAt);

    const loaded = getWorkspacePreset(workspaceDir, { dataDir });
    assert.equal(loaded.exists, true);
    assert.deepEqual(loaded.preset, saved.preset);

    const otherLoaded = getWorkspacePreset(otherDir, { dataDir });
    assert.equal(otherLoaded.exists, false);
    assert.deepEqual(otherLoaded.preset, DEFAULT_WORKSPACE_PRESET);

    const reset = resetWorkspacePreset(workspaceDir, { dataDir });
    assert.equal(reset.exists, false);
    assert.equal(reset.isCustomized, false);
    assert.deepEqual(reset.preset, DEFAULT_WORKSPACE_PRESET);
    assert.equal(getWorkspacePreset(workspaceDir, { dataDir }).exists, false);
  });

  it('inherits parent workspace branch rules for multi-repo sub-repositories', () => {
    saveWorkspacePreset(
      workspaceDir,
      { devBranch: 'integration', mainBranch: 'production' },
      { dataDir },
    );

    assert.deepEqual(resolveEffectiveBranchRules(subRepoDir, { dataDir }), {
      devBranch: 'integration',
      mainBranch: 'production',
    });
    assert.deepEqual(resolveEffectiveBranchRules(otherDir, { dataDir }), {
      devBranch: null,
      mainBranch: null,
    });

    // Sub-repo override takes precedence over parent workspace rule
    saveWorkspacePreset(subRepoDir, { devBranch: 'api-dev', mainBranch: 'api-main' }, { dataDir });
    assert.deepEqual(resolveEffectiveBranchRules(subRepoDir, { dataDir }), {
      devBranch: 'api-dev',
      mainBranch: 'api-main',
    });

    assert.equal(
      getBranchRulesCacheKey({ devBranch: 'api-dev', mainBranch: 'api-main' }),
      'dev=api-dev;main=api-main',
    );
    assert.equal(getBranchRulesCacheKey(null), 'dev=;main=');
  });
});
