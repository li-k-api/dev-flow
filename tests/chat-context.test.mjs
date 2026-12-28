import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANTIGRAVITY_UI_META_KEY,
  buildCodeSelectionAttachment,
  buildDiffActionAttachment,
  buildFileAttachment,
  buildModelContextBlocks,
  buildPickedElementAttachment,
  buildPickedElementsBundleAttachment,
  formatSelectionGroupLabel,
  getBaseName,
  joinWorkspacePath,
} from '../src/chat-context.mjs';
import {
  applyIssueTitlePrefix,
  DEFAULT_NEW_ISSUE_BODY,
  DEFAULT_NEW_ISSUE_TITLE,
  detectIssueTitlePrefix,
  hasMeaningfulIssueTitle,
  ISSUE_TYPE_OPTIONS,
  parseLabelsCsv,
  toggleLabelInList,
} from '../src/issue-template.mjs';

describe('chat-context helpers', () => {
  it('joins workspace paths cleanly without leading slash when root is empty', () => {
    assert.equal(joinWorkspacePath('/repo/app', 'src/index.ts'), '/repo/app/src/index.ts');
    assert.equal(joinWorkspacePath('/repo/app///', '///src/index.ts'), '/repo/app/src/index.ts');
    assert.equal(joinWorkspacePath('', 'src/index.ts'), 'src/index.ts');
    assert.equal(joinWorkspacePath('/repo/app/', ''), '/repo/app');
    assert.equal(getBaseName('src/components/Button.tsx'), 'Button.tsx');
    assert.equal(getBaseName('a\\b\\c.txt'), 'c.txt');
  });

  it('builds single and grouped model context blocks with com.google.antigravity/ui meta', () => {
    assert.deepEqual(buildModelContextBlocks([]), []);

    assert.deepEqual(buildModelContextBlocks([{ comment: 'plain text' }]), [
      { type: 'text', text: 'plain text' },
    ]);

    const single = buildModelContextBlocks([
      {
        comment: '[Code] /repo/src/app.ts:L10-L20\n---\n',
        label: 'app.ts:L10-L20',
        description: '코드 선택 · /repo/src/app.ts:L10-L20',
      },
    ]);
    assert.equal(single.length, 1);
    assert.deepEqual(single[0]._meta?.[ANTIGRAVITY_UI_META_KEY], {
      label: 'app.ts:L10-L20',
      description: '코드 선택 · /repo/src/app.ts:L10-L20',
    });
    assert.equal('group' in (single[0]._meta?.[ANTIGRAVITY_UI_META_KEY] || {}), false);

    const grouped = buildModelContextBlocks(
      [
        buildFileAttachment({ rootPath: '/repo', relPath: 'src/a.ts', type: 'file' }),
        buildFileAttachment({ rootPath: '/repo', relPath: 'src/dir', type: 'dir' }),
      ],
      { groupLabel: formatSelectionGroupLabel([{ type: 'file' }, { type: 'dir' }]) },
    );
    assert.equal(grouped.length, 2);
    assert.deepEqual(grouped[0], {
      type: 'text',
      text: '파일: /repo/src/a.ts',
      _meta: {
        [ANTIGRAVITY_UI_META_KEY]: {
          label: 'a.ts',
          description: '파일 · /repo/src/a.ts',
          group: { label: '파일·폴더 2개' },
        },
      },
    });
    assert.deepEqual(grouped[1], {
      type: 'text',
      text: '폴더: /repo/src/dir',
      _meta: {
        [ANTIGRAVITY_UI_META_KEY]: {
          label: 'dir/',
          description: '폴더 · /repo/src/dir',
          group: { label: '파일·폴더 2개' },
        },
      },
    });
  });

  it('builds code selection and picked element attachments with workspace absolute paths', () => {
    const codeAtt = buildCodeSelectionAttachment({
      rootPath: '/abs/workspace/',
      filePath: 'src/app.ts',
      lineRange: 'L10-L20',
    });
    assert.equal(codeAtt.comment, '[Code] /abs/workspace/src/app.ts:L10-L20\n---\n');
    assert.equal(codeAtt.label, 'app.ts:L10-L20');
    assert.equal(codeAtt.description, '코드 선택 · /abs/workspace/src/app.ts:L10-L20');

    const pickedAtt = buildPickedElementAttachment({
      rootPath: '/abs/workspace',
      filePath: 'public/index.html',
      lineRange: 'L42',
      tagName: 'button',
      id: 'submit',
      selector: 'form > button#submit',
      kind: 'html',
      comment: '[HTML Component] /abs/workspace/public/index.html:L42\n---\n',
    });
    assert.equal(pickedAtt.label, 'index.html:L42 <button#submit>');
    assert.equal(
      pickedAtt.description,
      'HTML 요소 · /abs/workspace/public/index.html:L42 (form > button#submit)',
    );
  });

  it('formats multi-selection pill group labels', () => {
    assert.equal(formatSelectionGroupLabel([]), '0개 항목');
    assert.equal(formatSelectionGroupLabel([{ type: 'file' }, { type: 'file' }]), '파일 2개');
    assert.equal(formatSelectionGroupLabel([{ type: 'dir' }, { type: 'dir' }]), '폴더 2개');
    assert.equal(formatSelectionGroupLabel([{ type: 'file' }, { type: 'dir' }]), '파일·폴더 2개');
  });

  it('builds diff action attachments for commit drafts, reviews, and conflict help', () => {
    const commitAtt = buildDiffActionAttachment({
      kind: 'commit-draft',
      bundle: {
        branch: 'feat/#10-diff',
        resolvedMode: 'staged',
        files: [{}, {}],
        totalAdditions: 12,
        totalDeletions: 3,
      },
      prompt: 'PROMPT',
    });
    assert.equal(commitAtt.comment, 'PROMPT');
    assert.equal(commitAtt.label, '커밋 초안 · 파일 2개 (Staged)');
    assert.equal(commitAtt.description, '커밋 초안 · feat/#10-diff · 파일 2개 · +12 / -3');

    const conflictAtt = buildDiffActionAttachment({
      kind: 'conflict-help',
      fileCount: 3,
      prompt: 'CONFLICT',
    });
    assert.equal(conflictAtt.label, '충돌 해결 · 파일 3개');
    assert.equal(conflictAtt.description, '충돌 해결 · 파일 3개');
  });

  it('builds picked element bundle attachments and emits resource_link/image blocks', () => {
    const bundleAtt = buildPickedElementsBundleAttachment({
      rootPath: '/repo',
      filePath: 'web/index.html',
      kind: 'html',
      count: 3,
      prompt: 'BUNDLE_PROMPT',
      resourceLinks: [
        {
          uri: 'devflow://captures/0123456789abcdef0123456789abcdef.png',
          name: 'btn-L10.png',
          mimeType: 'image/png',
          title: 'button L10 캡처',
        },
      ],
      images: [{ data: 'AAAA', mimeType: 'image/png' }],
    });
    assert.equal(bundleAtt.label, 'HTML 수정 지시 · 요소 3개');
    assert.equal(bundleAtt.description, 'index.html · /repo/web/index.html (3개 요소 묶음)');

    const blocks = buildModelContextBlocks([bundleAtt]);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].type, 'text');
    assert.deepEqual(blocks[1], {
      type: 'resource_link',
      uri: 'devflow://captures/0123456789abcdef0123456789abcdef.png',
      name: 'btn-L10.png',
      mimeType: 'image/png',
      title: 'button L10 캡처',
    });
    assert.deepEqual(blocks[2], {
      type: 'image',
      data: 'AAAA',
      mimeType: 'image/png',
    });
  });
});

describe('issue-template helpers', () => {
  it('provides defaults matching rules/AGENTS.md', () => {
    assert.deepEqual(
      ISSUE_TYPE_OPTIONS.map((o) => o.tag),
      ['[기능]', '[개선]', '[버그]'],
    );
    assert.equal(DEFAULT_NEW_ISSUE_TITLE, '[기능] ');
    assert.ok(DEFAULT_NEW_ISSUE_BODY.includes('## 왜 하나요?'));
    assert.ok(DEFAULT_NEW_ISSUE_BODY.includes('## 끝나면 뭐가 달라지나요?'));
    assert.ok(DEFAULT_NEW_ISSUE_BODY.includes('- [ ] '));
    assert.ok(DEFAULT_NEW_ISSUE_BODY.includes('## 주의사항'));
  });

  it('detects, replaces, and validates issue title prefixes', () => {
    assert.equal(detectIssueTitlePrefix('[버그] 로그인 오류'), '[버그]');
    assert.equal(detectIssueTitlePrefix('  [개선] 속도 개선'), '[개선]');
    assert.equal(detectIssueTitlePrefix('일반 제목'), null);

    assert.equal(applyIssueTitlePrefix('[기능] 새 알림', '[개선]'), '[개선] 새 알림');
    assert.equal(applyIssueTitlePrefix('새 알림', '[버그]'), '[버그] 새 알림');
    assert.equal(applyIssueTitlePrefix('[기능] ', '[버그]'), '[버그] ');

    assert.equal(hasMeaningfulIssueTitle(''), false);
    assert.equal(hasMeaningfulIssueTitle('   '), false);
    assert.equal(hasMeaningfulIssueTitle('[기능]'), false);
    assert.equal(hasMeaningfulIssueTitle('[개선]   '), false);
    assert.equal(hasMeaningfulIssueTitle('[기능] 알림 추가'), true);
    assert.equal(hasMeaningfulIssueTitle('기존 제목 수정'), true);
  });

  it('parses and toggles label lists cleanly', () => {
    assert.deepEqual(parseLabelsCsv('bug, enhancement, bug, , docs '), [
      'bug',
      'enhancement',
      'docs',
    ]);
    assert.deepEqual(toggleLabelInList(['bug'], 'enhancement'), ['bug', 'enhancement']);
    assert.deepEqual(toggleLabelInList(['bug', 'enhancement'], 'bug'), ['enhancement']);
    assert.deepEqual(toggleLabelInList(['bug'], '  '), ['bug']);
  });
});
