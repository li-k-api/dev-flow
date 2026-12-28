import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findActiveDiffLineIndex, parseChangedLines } from '../src/diff-lines.mjs';

// Real `git diff HEAD` output, so the parser is checked against what the server sends.
describe('parseChangedLines', () => {
  let repo;
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
  const diffAfter = (before, afterText) => {
    writeFileSync(join(repo, 'f.txt'), before);
    git('add', 'f.txt');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    writeFileSync(join(repo, 'f.txt'), afterText);
    return git('diff', 'HEAD', '--', 'f.txt');
  };
  const lines = (...xs) => `${xs.join('\n')}\n`;

  before(() => {
    repo = mkdtempSync(join(tmpdir(), 'diff-lines-'));
    git('init', '-q');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('returns nothing for an empty or missing diff', () => {
    const empty = { added: [], modified: [], deletedBefore: [] };
    assert.deepEqual(parseChangedLines(''), empty);
    assert.deepEqual(parseChangedLines(null), empty);
    assert.deepEqual(parseChangedLines(undefined), empty);
  });

  it('marks a changed line as modified', () => {
    const diff = diffAfter(lines('a', 'b', 'c'), lines('a', 'B', 'c'));
    assert.deepEqual(parseChangedLines(diff), { added: [], modified: [2], deletedBefore: [] });
  });

  it('marks inserted lines as added', () => {
    const diff = diffAfter(lines('a', 'b', 'c'), lines('a', 'b', 'x', 'y', 'c'));
    assert.deepEqual(parseChangedLines(diff), { added: [3, 4], modified: [], deletedBefore: [] });
  });

  it('marks a removed block as modified when it was replaced by more lines', () => {
    const diff = diffAfter(lines('a', 'b', 'c', 'd'), lines('a', 'X', 'Y', 'Z', 'd'));
    assert.deepEqual(parseChangedLines(diff), {
      added: [],
      modified: [2, 3, 4],
      deletedBefore: [],
    });
  });

  it('puts a deletion marker above the line that follows the removed lines', () => {
    const middle = diffAfter(lines('a', 'b', 'c', 'd'), lines('a', 'd'));
    assert.deepEqual(parseChangedLines(middle), { added: [], modified: [], deletedBefore: [2] });

    const first = diffAfter(lines('a', 'b', 'c'), lines('b', 'c'));
    assert.deepEqual(parseChangedLines(first), { added: [], modified: [], deletedBefore: [1] });
  });

  it('reports lines removed at the end as last line + 1', () => {
    const diff = diffAfter(lines('a', 'b', 'c', 'd'), lines('a', 'b'));
    assert.deepEqual(parseChangedLines(diff), { added: [], modified: [], deletedBefore: [3] });
  });

  it('handles several hunks in one file', () => {
    const base = Array.from({ length: 30 }, (_, i) => `line${i + 1}`);
    const changed = [...base];
    changed[1] = 'changed2';
    changed.splice(25, 0, 'new26');
    const diff = diffAfter(lines(...base), lines(...changed));
    assert.deepEqual(parseChangedLines(diff), { added: [26], modified: [2], deletedBefore: [] });
  });

  it('does not treat removed lines starting with "--" as headers', () => {
    const diff = diffAfter(lines('a', '-- comment', '--- rule', 'b'), lines('a', 'b'));
    assert.deepEqual(parseChangedLines(diff), { added: [], modified: [], deletedBefore: [2] });
  });

  it('ignores the "No newline at end of file" marker', () => {
    const diff = diffAfter('a\nb', 'a\nc');
    assert.match(diff, /No newline at end of file/);
    assert.deepEqual(parseChangedLines(diff), { added: [], modified: [2], deletedBefore: [] });
  });

  it('locates the diff line owning an active find match index', () => {
    assert.equal(findActiveDiffLineIndex([], 0), -1);
    assert.equal(findActiveDiffLineIndex([{ ranges: [{ start: 0, end: 1 }], offset: 0 }], -1), -1);

    const entries = [
      { ranges: [], offset: 0 },
      { ranges: [{ start: 0, end: 2 }], offset: 0 }, // match 0
      { ranges: [], offset: 1 },
      { ranges: [], offset: 1 },
      {
        ranges: [
          { start: 0, end: 1 },
          { start: 3, end: 4 },
          { start: 6, end: 7 },
        ],
        offset: 1,
      }, // matches 1, 2, 3
      { ranges: [{ start: 1, end: 2 }], offset: 4 }, // match 4
    ];

    assert.equal(findActiveDiffLineIndex(entries, 0), 1);
    assert.equal(findActiveDiffLineIndex(entries, 1), 4);
    assert.equal(findActiveDiffLineIndex(entries, 2), 4);
    assert.equal(findActiveDiffLineIndex(entries, 3), 4);
    assert.equal(findActiveDiffLineIndex(entries, 4), 5);
    assert.equal(findActiveDiffLineIndex(entries, 5), -1);
  });
});
