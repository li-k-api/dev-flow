import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatChangedSubtitle,
  isTestPath,
  partitionSearchResults,
  summarizeChangedFiles,
} from '../src/file-changes.mjs';

describe('file-changes helpers', () => {
  it('summarizes changed files in fixed status order and counts staged entries', () => {
    assert.deepEqual(summarizeChangedFiles(null), { total: 0, stagedCount: 0, counts: [] });
    assert.deepEqual(summarizeChangedFiles([]), { total: 0, stagedCount: 0, counts: [] });

    const summary = summarizeChangedFiles([
      { path: 'z.ts', status: 'U', staged: false },
      { path: 'd.ts', status: 'D', staged: true },
      { path: 'r.ts', status: 'R', staged: true },
      { path: 'u.ts', status: '?', staged: false },
      { path: 'a.ts', status: 'A', staged: true },
      { path: 'm1.ts', status: 'M', staged: false },
      { path: 'm2.ts', status: 'M', staged: true },
    ]);

    assert.equal(summary.total, 7);
    assert.equal(summary.stagedCount, 4);
    assert.deepEqual(summary.counts, [
      { status: 'M', label: 'M', count: 2 },
      { status: 'A', label: 'A', count: 1 },
      { status: '?', label: 'U', count: 1 },
      { status: 'R', label: 'R', count: 1 },
      { status: 'D', label: 'D', count: 1 },
      { status: 'U', label: '!', count: 1 },
    ]);
  });

  it('partitions search results into matching changed files and deduplicated remaining results', () => {
    const changed = [
      { path: 'src/components/FileTab.tsx', oldPath: null, status: 'M' },
      { path: 'src/renamed-new.ts', oldPath: 'src/legacy-old.ts', status: 'R' },
    ];
    const searchResults = [
      { name: 'src', path: 'src', type: 'dir' },
      { name: 'components', path: 'src/components', type: 'dir' },
      { name: 'FileTab.tsx', path: 'src/components/FileTab.tsx', type: 'file', status: 'M' },
      { name: 'OtherTab.tsx', path: 'src/components/OtherTab.tsx', type: 'file', status: null },
    ];

    assert.deepEqual(partitionSearchResults(searchResults, changed, '   '), {
      matchedChanged: [],
      otherResults: searchResults,
    });

    const byName = partitionSearchResults(searchResults, changed, 'TAB');
    assert.deepEqual(
      byName.matchedChanged.map((c) => c.path),
      ['src/components/FileTab.tsx'],
    );
    assert.deepEqual(
      byName.otherResults.map((r) => `${r.type}:${r.path}`),
      ['dir:src', 'dir:src/components', 'file:src/components/OtherTab.tsx'],
    );

    const byOldPath = partitionSearchResults(searchResults, changed, 'legacy-old');
    assert.deepEqual(
      byOldPath.matchedChanged.map((c) => c.path),
      ['src/renamed-new.ts'],
    );
    assert.equal(byOldPath.otherResults.length, searchResults.length);
  });

  it('formats subtitles for nested, root, and renamed changed files', () => {
    assert.equal(
      formatChangedSubtitle({ path: 'src/components/FileTab.tsx', oldPath: null, status: 'M' }),
      'src/components',
    );
    assert.equal(formatChangedSubtitle({ path: 'README.md', oldPath: null, status: 'M' }), '');
    assert.equal(
      formatChangedSubtitle({ path: 'src/new.ts', oldPath: 'src/old.ts', status: 'R' }),
      '← src/old.ts',
    );
    assert.equal(formatChangedSubtitle({ path: 'src/new.ts', oldPath: null, status: 'R' }), 'src');
  });

  it('recognizes test files by folder and by name', () => {
    for (const p of [
      'tests/app.test.mjs',
      'src/__tests__/Button.tsx',
      'web/e2e/login.ts',
      'src/utils/format.test.ts',
      'src/Button.spec.jsx',
      'pkg/server_test.go',
      'app/test_models.py',
      'Sources/AppTests/LoginTests.swift',
      'src/main/java/FooTest.java',
      'src/__snapshots__/a.snap',
      'components/Card.stories.test.tsx',
    ]) {
      assert.equal(isTestPath(p), true, p);
    }
    for (const p of [
      '',
      null,
      'src/latest.ts',
      'src/contest/entry.ts',
      'testing.md',
      'src/attestation.mjs',
      'src/Test.java',
      'docs/test-plan.md',
    ]) {
      assert.equal(isTestPath(p), false, String(p));
    }
  });
});
