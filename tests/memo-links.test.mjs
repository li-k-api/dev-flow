import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findMemosForFile,
  findMemosForIssue,
  formatMemoIssueDraft,
  MAX_LINKS_PER_KIND,
  normalizeMemoLinks,
  sortMemosPinnedFirst,
} from '../src/memo-links.mjs';

describe('memo-links helpers', () => {
  it('normalizes valid links, deduplicates, caps count, and omits empty structures', () => {
    assert.equal(normalizeMemoLinks(undefined), undefined);
    assert.equal(normalizeMemoLinks(null), undefined);
    assert.equal(normalizeMemoLinks({ files: [], issues: [] }), undefined);

    const normalized = normalizeMemoLinks({
      files: [
        { repoPath: '/repo/app/', path: 'src\\a.ts' },
        { repoPath: '/repo/app', path: 'src/a.ts' },
        { repoPath: '/repo/app', path: 'src/b.ts' },
      ],
      issues: [
        { number: 16, repoPath: '/repo/app/', remoteSlug: 'org/app', titleSnapshot: '  Memo  ' },
        { number: 16, repoPath: '/repo/app', remoteSlug: 'org/app', titleSnapshot: 'Dup' },
        { number: 18, repoPath: '/repo/app' },
      ],
    });
    assert.deepEqual(normalized, {
      files: [
        { repoPath: '/repo/app', path: 'src/a.ts' },
        { repoPath: '/repo/app', path: 'src/b.ts' },
      ],
      issues: [
        { number: 16, repoPath: '/repo/app', remoteSlug: 'org/app', titleSnapshot: 'Memo' },
        { number: 18, repoPath: '/repo/app' },
      ],
    });

    const manyFiles = Array.from({ length: 30 }, (_, i) => ({
      repoPath: '/repo',
      path: `src/f${i}.js`,
    }));
    assert.equal(normalizeMemoLinks({ files: manyFiles }).files.length, MAX_LINKS_PER_KIND);
  });

  it('rejects invalid file paths and issue numbers with 400 status', () => {
    assert.throws(() => normalizeMemoLinks({ files: [{ repoPath: '/repo', path: '../etc' }] }), {
      status: 400,
    });
    assert.throws(() => normalizeMemoLinks({ files: [{ repoPath: '/repo', path: '/abs/file' }] }), {
      status: 400,
    });
    assert.throws(() => normalizeMemoLinks({ issues: [{ number: -1 }] }), { status: 400 });
    assert.throws(() => normalizeMemoLinks({ issues: [{ number: 1.5 }] }), { status: 400 });
    assert.throws(() => normalizeMemoLinks('bad'), { status: 400 });
  });

  it('sorts pinned memos first and scopes file/issue reverse lookups safely', () => {
    const notes = [
      {
        id: 'm1',
        title: 'older unpinned',
        content: '',
        updatedAt: '2026-12-27T00:00:00Z',
        links: {
          files: [{ repoPath: '/repo/a', path: 'src/app.ts' }],
          issues: [{ number: 16, repoPath: '/repo/a', remoteSlug: 'org/a' }],
        },
      },
      {
        id: 'm2',
        title: 'pinned memo',
        content: '',
        pinned: true,
        updatedAt: '2026-12-26T00:00:00Z',
        links: {
          files: [{ repoPath: '/repo/a', path: 'src/app.ts' }],
          issues: [{ number: 16, repoPath: '/repo/a', remoteSlug: 'ORG/A' }],
        },
      },
      {
        id: 'm3',
        title: 'other repo',
        content: '',
        updatedAt: '2026-12-29T00:00:00Z',
        links: {
          files: [{ repoPath: '/repo/b', path: 'src/app.ts' }],
          issues: [{ number: 16, repoPath: '/repo/b', remoteSlug: 'org/b' }],
        },
      },
    ];

    assert.deepEqual(
      sortMemosPinnedFirst(notes).map((n) => n.id),
      ['m2', 'm1', 'm3'],
    );
    assert.deepEqual(
      findMemosForFile(notes, { repoPath: '/repo/a', filePath: 'src/app.ts' }).map((n) => n.id),
      ['m2', 'm1'],
    );
    assert.deepEqual(
      findMemosForIssue(notes, { repoPath: '/repo/a', remoteSlug: 'org/a', issueNumber: 16 }).map(
        (n) => n.id,
      ),
      ['m2', 'm1'],
    );
  });

  it('formats memo notes into rules/AGENTS.md compatible issue drafts', () => {
    const defaultTitleDraft = formatMemoIssueDraft({
      id: 'memo-1',
      title: '메모 1',
      content: '새 단축키 안내 추가\n- [ ] 도움말 버튼 노출\n- [ ] Esc 닫기 지원',
    });
    assert.equal(defaultTitleDraft.title, '[기능] 새 단축키 안내 추가');
    assert.equal(defaultTitleDraft.sourceMemoId, 'memo-1');
    assert.match(defaultTitleDraft.body, /## 왜 하나요\?/);
    assert.match(defaultTitleDraft.body, /- 새 단축키 안내 추가/);
    assert.match(defaultTitleDraft.body, /## 끝나면 뭐가 달라지나요\?/);
    assert.match(defaultTitleDraft.body, /- \[ \] 도움말 버튼 노출/);

    const prefixedDraft = formatMemoIssueDraft({
      id: 'memo-2',
      title: '[버그] 저장 상태 깜빡임 수정',
      content: '## 왜 하나요?\n\n- 이미 정리된 본문',
    });
    assert.equal(prefixedDraft.title, '[버그] 저장 상태 깜빡임 수정');
    assert.equal(prefixedDraft.body, '## 왜 하나요?\n\n- 이미 정리된 본문');
  });
});
