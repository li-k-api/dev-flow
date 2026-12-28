import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildCheckFailureAttachment } from '../src/chat-context.mjs';
import {
  buildCheckFailurePrompt,
  createBoundedOutputBuffer,
  detectNodePackageManager,
  discoverWorkspaceChecks,
  extractFailureExcerpt,
  formatDurationMs,
  isWatchOrDevScript,
  stripAnsi,
  summarizeCheckRun,
  toPublicCheckItem,
} from '../src/workspace-checks.mjs';

describe('workspace-checks helpers', () => {
  it('detects package managers and excludes watch/dev/fix/arbitrary scripts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'df-checks-node-'));
    try {
      writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'demo',
          scripts: {
            dev: 'vite dev',
            test: 'node --test',
            'test:watch': 'vitest --watch',
            'test:unit': 'vitest run',
            typecheck: 'tsc --noEmit',
            lint: 'biome lint .',
            'check:fix': 'biome check --write .',
            build: 'vite build',
            deploy: 'rm -rf /',
          },
        }),
      );

      assert.equal(detectNodePackageManager(dir), 'pnpm');
      assert.equal(isWatchOrDevScript('vite dev'), true);
      assert.equal(isWatchOrDevScript('vitest --watch'), true);
      assert.equal(isWatchOrDevScript('vitest run --watch=false'), false);
      assert.equal(isWatchOrDevScript('vite build'), false);

      const checks = discoverWorkspaceChecks(dir);
      const ids = checks.map((c) => c.id);
      assert.deepEqual(ids, [
        'pnpm:test',
        'pnpm:test:unit',
        'pnpm:typecheck',
        'pnpm:lint',
        'pnpm:build',
      ]);
      assert.equal(checks.find((c) => c.id === 'pnpm:test').primary, true);
      assert.equal(checks.find((c) => c.id === 'pnpm:test:unit').primary, false);

      const pub = toPublicCheckItem(checks[0]);
      assert.equal('cmd' in pub, false);
      assert.equal('args' in pub, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers safe fixed commands for Rust, Go, and Python workspaces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'df-checks-poly-'));
    try {
      writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "demo"\n');
      writeFileSync(join(dir, 'go.mod'), 'module example.com/demo\n');
      writeFileSync(join(dir, 'pyproject.toml'), '[tool.pytest.ini_options]\n[tool.ruff]\n');

      const ids = discoverWorkspaceChecks(dir).map((c) => c.id);
      assert.ok(ids.includes('cargo:test'));
      assert.ok(ids.includes('cargo:check'));
      assert.ok(ids.includes('cargo:clippy'));
      assert.ok(ids.includes('cargo:build'));
      assert.ok(ids.includes('go:test'));
      assert.ok(ids.includes('go:vet'));
      assert.ok(ids.includes('go:build'));
      assert.ok(ids.includes('py:pytest'));
      assert.ok(ids.includes('py:ruff'));
      assert.equal(ids.includes('py:mypy'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bounds large outputs preserving head and tail and formats failure prompts cleanly', () => {
    const buf = createBoundedOutputBuffer(512, 128);
    buf.append(`HEAD_MARKER_${'a'.repeat(180)}\n`);
    buf.append(`${'m'.repeat(800)}\n`);
    buf.append('TAIL_MARKER_ERROR');
    const snap = buf.snapshot();
    assert.equal(snap.truncated, true);
    assert.match(snap.text, /^HEAD_MARKER_/);
    assert.match(snap.text, /중간 출력 .* 생략/);
    assert.match(snap.text, /TAIL_MARKER_ERROR$/);

    const colored = '\u001b[31mFAIL\u001b[0m tests/a.test.mjs\nError: boom';
    assert.equal(stripAnsi(colored), 'FAIL tests/a.test.mjs\nError: boom');
    assert.equal(formatDurationMs(420), '420ms');
    assert.equal(formatDurationMs(1850), '1.9s');
    assert.equal(formatDurationMs(72000), '1m 12s');
    assert.equal(summarizeCheckRun(colored, 'failed', 1), 'Error: boom');
    assert.match(extractFailureExcerpt(colored, 200), /Error: boom/);

    const run = {
      checkId: 'npm:test',
      category: 'test',
      label: 'test',
      commandPreview: 'npm run test',
      status: 'failed',
      exitCode: 1,
      durationMs: 1200,
      output: colored,
      outputTruncated: false,
    };
    const prompt = buildCheckFailurePrompt(run, { repoPath: '/repo/demo', branch: 'feat/17' });
    assert.match(prompt, /npm run test/);
    assert.match(prompt, /Error: boom/);
    assert.match(prompt, /feat\/17/);

    const attachment = buildCheckFailureAttachment({ run, prompt });
    assert.equal(attachment.label, '점검 실패 · test');
    assert.match(attachment.description, /exit 1/);
  });
});
