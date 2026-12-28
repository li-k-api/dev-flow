import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createGitClient } from '../src/git.mjs';
import { parseGitBlamePorcelain } from '../src/git-blame.mjs';

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ZERO_SHA = '0'.repeat(40);

describe('git-blame', () => {
  it('parses porcelain output with deduplicated commits, repeated SHAs, uncommitted lines, and issue numbers', () => {
    const raw = [
      `${SHA_A} 1 1 2`,
      'author 홍길동',
      'author-mail <hong@example.com>',
      'author-time 1700000000',
      'summary feat: 로그인 화면 추가 (#42)',
      'filename app.js',
      '\tconst a = 1;',
      `${SHA_A} 2 2`,
      'filename app.js',
      '\tconst b = 2;',
      `${SHA_B} 3 3 1`,
      'author Kim',
      'author-mail <kim@example.com>',
      'author-time 1700003600',
      'summary fix: 버그 수정 (#7, #12)',
      'filename app.js',
      '\tconst c = 3;',
      `${ZERO_SHA} 4 4 1`,
      'author Not Committed Yet',
      'author-mail <not.committed.yet>',
      'author-time 1700007200',
      'summary Version of app.js from index',
      'filename app.js',
      '\tconst d = 4;',
    ].join('\n');

    const parsed = parseGitBlamePorcelain(raw);
    assert.equal(parsed.startLine, 1);
    assert.equal(parsed.endLine, 4);
    assert.deepEqual(parsed.lineShas, [SHA_A, SHA_A, SHA_B, ZERO_SHA]);

    assert.equal(parsed.commits[SHA_A].shortSha, 'aaaaaaa');
    assert.equal(parsed.commits[SHA_A].authorName, '홍길동');
    assert.equal(parsed.commits[SHA_A].authorEmail, 'hong@example.com');
    assert.equal(parsed.commits[SHA_A].uncommitted, false);
    assert.deepEqual(parsed.commits[SHA_A].issueNumbers, [42]);

    assert.deepEqual(parsed.commits[SHA_B].issueNumbers, [7, 12]);

    assert.equal(parsed.commits[ZERO_SHA].uncommitted, true);
    assert.equal(parsed.commits[ZERO_SHA].authorName, '미커밋 변경');
    assert.deepEqual(parsed.commits[ZERO_SHA].issueNumbers, []);
  });

  it('returns empty structure for empty input', () => {
    const parsed = parseGitBlamePorcelain('');
    assert.deepEqual(parsed.commits, {});
    assert.deepEqual(parsed.lineShas, []);
    assert.equal(parsed.endLine, 0);
  });

  it('runs getFileBlame against a real temporary git repo including range and untracked handling', async () => {
    const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-blame-')));
    const git = createGitClient();
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
    };
    const run = (...args) => execFileSync('git', args, { cwd: repoDir, env, stdio: 'pipe' });

    try {
      run('init');
      run('checkout', '-b', 'main');

      const emptyFile = join(repoDir, 'untracked.txt');
      writeFileSync(emptyFile, 'draft\n');

      // Empty repo (no commits yet)
      const noCommitRes = await git.getFileBlame(repoDir, 'untracked.txt');
      assert.equal(noCommitRes.available, false);
      assert.equal(noCommitRes.reason, 'no_commits');

      writeFileSync(join(repoDir, 'sample.js'), 'line1\nline2\nline3\n');
      run('add', 'sample.js');
      run('commit', '-m', 'feat: 초기 파일 작성 (#13)');

      const fullRes = await git.getFileBlame(repoDir, 'sample.js');
      assert.equal(fullRes.available, true);
      assert.equal(fullRes.startLine, 1);
      assert.equal(fullRes.endLine, 3);
      assert.equal(fullRes.lineShas.length, 3);
      const firstMeta = fullRes.commits[fullRes.lineShas[0]];
      assert.equal(firstMeta.authorName, 'Tester');
      assert.deepEqual(firstMeta.issueNumbers, [13]);

      const rangeRes = await git.getFileBlame(repoDir, 'sample.js', { startLine: 2, endLine: 3 });
      assert.equal(rangeRes.available, true);
      assert.equal(rangeRes.startLine, 2);
      assert.equal(rangeRes.endLine, 3);
      assert.equal(rangeRes.lineShas.length, 2);

      // Modify line 2 in working tree without committing
      writeFileSync(join(repoDir, 'sample.js'), 'line1\nline2-edited\nline3\n');
      const dirtyRes = await git.getFileBlame(repoDir, 'sample.js');
      assert.equal(dirtyRes.available, true);
      assert.equal(dirtyRes.commits[dirtyRes.lineShas[1]].uncommitted, true);

      // Untracked file in a repo with commits
      const untrackedRes = await git.getFileBlame(repoDir, 'untracked.txt');
      assert.equal(untrackedRes.available, false);
      assert.equal(untrackedRes.reason, 'untracked');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
