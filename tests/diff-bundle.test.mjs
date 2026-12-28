import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCommitDraftPrompt,
  buildDiffReviewPrompt,
  isGeneratedOrLockPath,
  truncateDiffBundle,
} from '../src/diff-bundle.mjs';

describe('diff-bundle helpers', () => {
  it('identifies lockfiles, minified assets, source maps, and compiled MCP bundles', () => {
    assert.equal(isGeneratedOrLockPath('package-lock.json'), true);
    assert.equal(isGeneratedOrLockPath('sub/pnpm-lock.yaml'), true);
    assert.equal(isGeneratedOrLockPath('yarn.lock'), true);
    assert.equal(isGeneratedOrLockPath('Cargo.lock'), true);
    assert.equal(isGeneratedOrLockPath('go.sum'), true);
    assert.equal(isGeneratedOrLockPath('public/app.min.js'), true);
    assert.equal(isGeneratedOrLockPath('public/app.css.map'), true);
    assert.equal(isGeneratedOrLockPath('mcp-server/dist/index.html'), true);

    assert.equal(isGeneratedOrLockPath('src/app.mjs'), false);
    assert.equal(isGeneratedOrLockPath('package.json'), false);
    assert.equal(isGeneratedOrLockPath('README.md'), false);
    assert.equal(isGeneratedOrLockPath(''), false);
  });

  it('omits generated/binary diffs and enforces per-file and total byte caps', () => {
    const bigLine = `+${'a'.repeat(120)}`;
    const bigDiff = Array.from({ length: 10 }, () => bigLine).join('\n');
    const result = truncateDiffBundle(
      [
        {
          path: 'package-lock.json',
          status: 'M',
          additions: 100,
          deletions: 50,
          diff: bigDiff,
        },
        {
          path: 'assets/logo.png',
          status: 'M',
          additions: null,
          deletions: null,
          isBinary: true,
          diff: '',
        },
        {
          path: 'src/big.js',
          status: 'M',
          additions: 10,
          deletions: 0,
          diff: bigDiff,
        },
        {
          path: 'src/overflow.js',
          status: 'A',
          additions: 10,
          deletions: 0,
          diff: bigDiff,
        },
      ],
      { maxFileBytes: 300, maxTotalBytes: 260 },
    );

    assert.equal(result.files.length, 4);
    assert.equal(result.totalAdditions, 120);
    assert.equal(result.totalDeletions, 50);
    assert.equal(result.truncated, true);
    assert.equal(result.includedDiffCount, 1);
    assert.equal(result.omittedDiffFiles.length, 3);
    assert.equal(result.files[0].skippedReason, '자동 생성/락파일 diff 생략');
    assert.equal(result.files[1].skippedReason, '바이너리 파일 diff 생략');
    assert.equal(result.files[2].truncated, true);
    assert.equal(result.files[3].skippedReason, '전체 크기 제한으로 diff 생략');
    assert.match(result.diffText, /파일 diff가 길어 잘림/);
    assert.ok(!result.diffText.includes('package-lock'));
  });

  it('builds Korean Conventional Commit draft and review prompts with optional issue number', () => {
    const baseBundle = {
      branch: 'feat/#10-diff-ai-actions',
      branchIssueNumber: 10,
      resolvedMode: 'staged',
      files: [
        {
          path: 'src/diff-bundle.mjs',
          status: 'A',
          additions: 80,
          deletions: 0,
          isBinary: false,
          skippedReason: null,
          truncated: false,
        },
      ],
      totalAdditions: 80,
      totalDeletions: 0,
      diffText: '+++ b/src/diff-bundle.mjs\n+export const ok = true;',
      truncated: false,
    };

    const commitPrompt = buildCommitDraftPrompt(baseBundle);
    assert.match(commitPrompt, /<type>: <한국어 한 줄 요약> \(#10\)/);
    assert.match(commitPrompt, /Staged 변경/);
    assert.match(commitPrompt, /```diff/);

    const noIssueCommitPrompt = buildCommitDraftPrompt({
      ...baseBundle,
      branch: 'dev',
      branchIssueNumber: null,
    });
    assert.match(noIssueCommitPrompt, /<type>: <한국어 한 줄 요약>`/);
    assert.ok(!noIssueCommitPrompt.includes('(#null)'));

    const reviewPrompt = buildDiffReviewPrompt(baseBundle);
    assert.match(reviewPrompt, /코드 리뷰/);
    assert.match(reviewPrompt, /버그 가능성 및 엣지 케이스/);
    assert.match(reviewPrompt, /src\/diff-bundle\.mjs/);
  });
});
