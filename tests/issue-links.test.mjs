import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildIssueGitIndex,
  buildIssueTimeline,
  extractIssueNumberFromBranch,
  extractIssueNumbersFromText,
  groupIssuesByRelease,
  tokenizeIssueReferences,
} from '../src/issue-links.mjs';

describe('issue-links helpers', () => {
  it('extracts issue numbers from feature branches while rejecting version and date names', () => {
    assert.equal(extractIssueNumberFromBranch('feat/meal-time-settings-54'), 54);
    assert.equal(extractIssueNumberFromBranch('fix/issue-12'), 12);
    assert.equal(extractIssueNumberFromBranch('issues/7'), 7);
    assert.equal(extractIssueNumberFromBranch('feat/54-foo'), 54);
    assert.equal(extractIssueNumberFromBranch('hotfix_38'), 38);
    assert.equal(extractIssueNumberFromBranch('origin/feat/bar-99'), 99);
    assert.equal(extractIssueNumberFromBranch('refs/heads/feat/#101-test'), 101);

    assert.equal(extractIssueNumberFromBranch('main'), null);
    assert.equal(extractIssueNumberFromBranch('master'), null);
    assert.equal(extractIssueNumberFromBranch('HEAD'), null);
    assert.equal(extractIssueNumberFromBranch('release/v1.2.0'), null);
    assert.equal(extractIssueNumberFromBranch('v1.0.0'), null);
    assert.equal(extractIssueNumberFromBranch('backup/2026-11-26'), null);
    assert.equal(extractIssueNumberFromBranch('feat/v2'), null);
    assert.equal(extractIssueNumberFromBranch(''), null);
    assert.equal(extractIssueNumberFromBranch(null), null);
  });

  it('extracts issue numbers and tokenizes commit subjects safely', () => {
    assert.deepEqual(extractIssueNumbersFromText('Closes #54, Fixes #38 (#54)'), [54, 38]);
    assert.deepEqual(
      extractIssueNumbersFromText("Merge branch 'feat/meal-time-settings-54' into main"),
      [54],
    );
    assert.deepEqual(
      extractIssueNumbersFromText('Merge pull request #60 from org/feat/x-54'),
      [60, 54],
    );
    assert.deepEqual(extractIssueNumbersFromText('color #ffffff and #0 and #123abc'), []);

    assert.deepEqual(tokenizeIssueReferences('feat: add settings (#54) for #38'), [
      { type: 'text', value: 'feat: add settings (' },
      { type: 'issue', issueNumber: 54, raw: '#54' },
      { type: 'text', value: ') for ' },
      { type: 'issue', issueNumber: 38, raw: '#38' },
    ]);
  });

  it('assigns multi-tag ownership, handles unreleased commits, and avoids squash-merge false unreleased', () => {
    const c1 = '1'.repeat(40);
    const c2 = '2'.repeat(40);
    const c3 = '3'.repeat(40);
    const c4 = '4'.repeat(40);
    const c5 = '5'.repeat(40);
    const cLeftover = '6'.repeat(40);

    const commits = [
      {
        sha: c5,
        shortSha: '5555555',
        parents: [c4],
        refs: [{ type: 'branch', name: 'main', isHead: true }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-26T10:00:00Z',
        subject: 'feat: unreleased feature (#54)',
      },
      {
        sha: cLeftover,
        shortSha: '6666666',
        parents: [c3],
        refs: [{ type: 'branch', name: 'feat/squash-40' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-24T12:00:00Z',
        subject: 'wip on leftover local branch',
      },
      {
        sha: c4,
        shortSha: '4444444',
        parents: [c3],
        refs: [{ type: 'tag', name: 'v1.2.0' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-25T10:00:00Z',
        subject: 'feat: squash merged (#40)',
      },
      {
        sha: c3,
        shortSha: '3333333',
        parents: [c2],
        refs: [{ type: 'tag', name: 'v1.1.0' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-20T10:00:00Z',
        subject: 'fix: bug in v1.1 (#30)',
      },
      {
        sha: c2,
        shortSha: '2222222',
        parents: [c1],
        refs: [{ type: 'tag', name: 'v1.0.0' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-10T10:00:00Z',
        subject: 'init (#10)',
      },
      {
        sha: c1,
        shortSha: '1111111',
        parents: [],
        refs: [],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-11-01T10:00:00Z',
        subject: 'root',
      },
    ];

    const tags = [
      { name: 'v1.2.0', sha: c4, date: '2026-11-25T10:00:00Z', message: 'Release 1.2' },
      { name: 'v1.1.0', sha: c3, date: '2026-11-20T10:00:00Z', message: 'Release 1.1' },
      { name: 'v1.0.0', sha: c2, date: '2026-11-10T10:00:00Z', message: 'Release 1.0' },
    ];

    const index = buildIssueGitIndex({ commits, tags, headSha: c5 });
    assert.equal(index.unreleasedCommitCount, 1);
    assert.deepEqual(
      index.tags.map((t) => ({ name: t.name, prevTag: t.prevTag, commitCount: t.commitCount })),
      [
        { name: 'v1.2.0', prevTag: 'v1.1.0', commitCount: 1 },
        { name: 'v1.1.0', prevTag: 'v1.0.0', commitCount: 1 },
        { name: 'v1.0.0', prevTag: null, commitCount: 2 },
      ],
    );
    assert.equal(index.issues['54'].releaseTag, null);
    assert.equal(index.issues['54'].hasUnreleasedCommits, true);
    assert.equal(index.issues['40'].releaseTag, 'v1.2.0');
    assert.equal(index.issues['40'].hasUnreleasedCommits, false);
    assert.equal(index.issues['30'].releaseTag, 'v1.1.0');
    assert.equal(index.issues['10'].releaseTag, 'v1.0.0');
  });

  it('groups issues into Open, Unreleased, Tag groups, and Untagged with branch sorting and search', () => {
    const gitIndex = {
      tags: [
        {
          name: 'v1.2.0',
          sha: 'a',
          date: '2026-11-25T00:00:00Z',
          message: '',
          prevTag: 'v1.1.0',
          commitCount: 1,
        },
        {
          name: 'v1.1.0',
          sha: 'b',
          date: '2026-11-20T00:00:00Z',
          message: '',
          prevTag: null,
          commitCount: 1,
        },
      ],
      unreleasedCommitCount: 1,
      issues: {
        54: { commitShas: ['c5'], tags: [], releaseTag: null, hasUnreleasedCommits: true },
        40: {
          commitShas: ['c4'],
          tags: ['v1.2.0'],
          releaseTag: 'v1.2.0',
          hasUnreleasedCommits: false,
        },
        30: {
          commitShas: ['c3'],
          tags: ['v1.1.0'],
          releaseTag: 'v1.1.0',
          hasUnreleasedCommits: false,
        },
      },
      commitsBySha: {},
    };

    const issues = [
      { number: 38, title: 'Other open', state: 'OPEN', labels: [{ name: 'enhancement' }] },
      { number: 55, title: 'Branch open', state: 'OPEN', labels: [] },
      { number: 54, title: 'Closed unreleased', state: 'CLOSED', labels: [] },
      { number: 40, title: 'Released 1.2', state: 'CLOSED', labels: [] },
      { number: 30, title: 'Released 1.1', state: 'CLOSED', labels: [] },
      { number: 12, title: 'Legacy closed', state: 'CLOSED', labels: [] },
    ];

    const grouped = groupIssuesByRelease({
      issues,
      gitIndex,
      branchIssueNumber: 55,
      searchQuery: '',
    });
    assert.deepEqual(
      grouped.openIssues.map((i) => i.number),
      [55, 38],
    );
    assert.deepEqual(
      grouped.unreleasedIssues.map((i) => i.number),
      [54],
    );
    assert.deepEqual(
      grouped.tagGroups[0].issues.map((i) => i.number),
      [40],
    );
    assert.deepEqual(
      grouped.tagGroups[1].issues.map((i) => i.number),
      [30],
    );
    assert.deepEqual(
      grouped.untaggedIssues.map((i) => i.number),
      [12],
    );

    const byTagSearch = groupIssuesByRelease({
      issues,
      gitIndex,
      branchIssueNumber: 55,
      searchQuery: 'v1.2',
    });
    assert.equal(byTagSearch.openIssues.length, 0);
    assert.equal(byTagSearch.tagGroups.length, 1);
    assert.equal(byTagSearch.tagGroups[0].tag.name, 'v1.2.0');
    assert.deepEqual(
      byTagSearch.tagGroups[0].issues.map((i) => i.number),
      [40],
    );
  });

  it('ignores temporary HEAD branches when release/dev refs exist, counts dev commits, and falls back to headSha otherwise', () => {
    const c1 = 'a'.repeat(40);
    const c2 = 'b'.repeat(40);
    const c3 = 'c'.repeat(40);
    const c4 = 'd'.repeat(40);

    const commits = [
      {
        sha: c4,
        shortSha: 'ddddddd',
        parents: [c3],
        refs: [{ type: 'branch', name: 'feat/#8-wip', isHead: true }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-26T12:00:00Z',
        subject: 'wip: draft work (#8) touching (#10)',
      },
      {
        sha: c3,
        shortSha: 'ccccccc',
        parents: [c2],
        refs: [{ type: 'branch', name: 'feat/#9-unmerged' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-26T11:00:00Z',
        subject: 'wip: unmerged only (#9)',
      },
      {
        sha: c2,
        shortSha: 'bbbbbbb',
        parents: [c1],
        refs: [
          { type: 'branch', name: 'dev' },
          { type: 'remote', name: 'origin/dev' },
        ],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-26T10:00:00Z',
        subject: 'feat: merged into dev (#2)',
      },
      {
        sha: c1,
        shortSha: 'aaaaaaa',
        parents: [],
        refs: [
          { type: 'branch', name: 'main' },
          { type: 'tag', name: 'v1.0.0' },
        ],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-20T10:00:00Z',
        subject: 'feat: initial release (#10)',
      },
    ];

    const tags = [
      { name: 'v1.0.0', sha: c1, date: '2026-12-20T10:00:00Z', message: 'Release 1.0' },
    ];
    const index = buildIssueGitIndex({ commits, tags, headSha: c4 });

    assert.equal(index.unreleasedCommitCount, 1);
    assert.equal(index.issues['2'].releaseTag, null);
    assert.equal(index.issues['2'].hasUnreleasedCommits, true);
    assert.equal(index.issues['10'].releaseTag, 'v1.0.0');
    assert.equal(index.issues['10'].hasUnreleasedCommits, false);
    assert.equal(index.issues['8'].releaseTag, null);
    assert.equal(index.issues['8'].hasUnreleasedCommits, false);
    assert.equal(index.issues['9'].releaseTag, null);
    assert.equal(index.issues['9'].hasUnreleasedCommits, false);

    const grouped = groupIssuesByRelease({
      issues: [
        { number: 2, title: 'Dev merged', state: 'CLOSED', labels: [] },
        { number: 8, title: 'WIP closed', state: 'CLOSED', labels: [] },
        { number: 10, title: 'Released', state: 'CLOSED', labels: [] },
      ],
      gitIndex: index,
    });
    assert.deepEqual(
      grouped.unreleasedIssues.map((i) => i.number),
      [2],
    );
    assert.deepEqual(
      grouped.untaggedIssues.map((i) => i.number),
      [8],
    );
    assert.deepEqual(
      grouped.tagGroups[0].issues.map((i) => i.number),
      [10],
    );

    // Fallback to headSha when no main/master/dev/develop refs exist.
    const customCommits = [
      {
        sha: c2,
        shortSha: 'bbbbbbb',
        parents: [c1],
        refs: [{ type: 'branch', name: 'trunk', isHead: true }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-26T10:00:00Z',
        subject: 'feat: custom trunk change (#3)',
      },
      {
        sha: c1,
        shortSha: 'aaaaaaa',
        parents: [],
        refs: [{ type: 'tag', name: 'v1.0.0' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-20T10:00:00Z',
        subject: 'init',
      },
    ];
    const fallbackIndex = buildIssueGitIndex({ commits: customCommits, tags, headSha: c2 });
    assert.equal(fallbackIndex.unreleasedCommitCount, 1);
    assert.equal(fallbackIndex.issues['3'].hasUnreleasedCommits, true);
  });

  it('indexes linked local/remote branches with sorting and builds unified issue timelines', () => {
    const c1 = '1'.repeat(40);
    const c2 = '2'.repeat(40);
    const cBranchOnly = '3'.repeat(40);

    const commits = [
      {
        sha: c2,
        shortSha: '2222222',
        parents: [c1],
        refs: [{ type: 'branch', name: 'feat/#9-timeline', isHead: true }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-28T10:00:00Z',
        subject: 'feat: timeline UI (#9)',
      },
      {
        sha: c1,
        shortSha: '1111111',
        parents: [],
        refs: [
          { type: 'branch', name: 'main' },
          { type: 'tag', name: 'v1.0.0' },
        ],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-27T10:00:00Z',
        subject: 'init (#9)',
      },
    ];
    const tags = [
      { name: 'v1.0.0', sha: c1, date: '2026-12-27T12:00:00Z', message: 'Release 1.0' },
    ];
    const branches = [
      {
        name: 'origin/feat/#9-timeline',
        scope: 'remote',
        sha: c2,
        shortSha: '2222222',
        isHead: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        gone: false,
        committerDate: '2026-12-28T10:00:00Z',
      },
      {
        name: 'feat/#9-timeline',
        scope: 'local',
        sha: c2,
        shortSha: '2222222',
        isHead: true,
        upstream: 'origin/feat/#9-timeline',
        ahead: 1,
        behind: 0,
        gone: false,
        committerDate: '2026-12-28T09:00:00Z',
      },
      {
        name: 'feat/#12-fresh-branch',
        scope: 'local',
        sha: cBranchOnly,
        shortSha: '3333333',
        isHead: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        gone: false,
        committerDate: '2026-12-28T11:00:00Z',
      },
    ];

    const index = buildIssueGitIndex({ commits, tags, branches, headSha: c2 });
    // Local HEAD branch sorts before remote
    assert.deepEqual(
      index.issues['9'].branches.map((b) => `${b.scope}:${b.name}`),
      ['local:feat/#9-timeline', 'remote:origin/feat/#9-timeline'],
    );
    assert.equal(index.issues['9'].branches[0].ahead, 1);

    // Branch with 0 commits still appears in issues map
    assert.deepEqual(index.issues['12'].commitShas, []);
    assert.equal(index.issues['12'].branches.length, 1);
    assert.equal(index.issues['12'].branches[0].name, 'feat/#12-fresh-branch');

    // Unified timeline for #9 merges branch badges onto commit c2 and sorts newest-first
    const timeline9 = buildIssueTimeline({
      link: index.issues['9'],
      commitsBySha: index.commitsBySha,
      tags: index.tags,
      driveLink: {
        fileId: 'drive-abc',
        fileName: '[완료]_타임라인.md',
        completed: true,
        completedAt: '2026-12-28T12:00:00Z',
        updatedAt: '2026-12-28T12:00:00Z',
        driveUrl: 'https://drive.google.com/open?id=drive-abc',
      },
    });
    assert.deepEqual(
      timeline9.map((e) => e.kind),
      ['drive', 'commit', 'release', 'commit'],
    );
    assert.equal(timeline9[1].branches.length, 2);

    // Standalone branch timeline event for #12 (no matching commit)
    const timeline12 = buildIssueTimeline({
      link: index.issues['12'],
      commitsBySha: index.commitsBySha,
      tags: index.tags,
      driveLink: null,
    });
    assert.equal(timeline12.length, 1);
    assert.equal(timeline12[0].kind, 'branch');
    assert.equal(timeline12[0].branch.name, 'feat/#12-fresh-branch');
  });

  it('respects custom branchRules in extractIssueNumberFromBranch and buildIssueGitIndex with safe fallback', () => {
    const branchRules = { devBranch: 'stage-2', mainBranch: 'prod-1' };
    assert.equal(extractIssueNumberFromBranch('stage-2', { branchRules }), null);
    assert.equal(extractIssueNumberFromBranch('prod-1', { branchRules }), null);
    assert.equal(extractIssueNumberFromBranch('feat/42-keep', { branchRules }), 42);

    const c1 = '1'.repeat(40);
    const c2 = '2'.repeat(40);
    const c3 = '3'.repeat(40);
    const commits = [
      {
        sha: c3,
        shortSha: '3333333',
        parents: [c2],
        refs: [{ type: 'branch', name: 'stage-2' }],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-29T00:00:00Z',
        subject: 'feat: unreleased on stage-2 (#22)',
      },
      {
        sha: c2,
        shortSha: '2222222',
        parents: [c1],
        refs: [
          { type: 'branch', name: 'prod-1' },
          { type: 'tag', name: 'v1.0.0' },
        ],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-28T00:00:00Z',
        subject: 'feat: released (#11)',
      },
      {
        sha: c1,
        shortSha: '1111111',
        parents: [],
        refs: [],
        authorName: 'Alice',
        authorEmail: 'a@example.com',
        authoredAt: '2026-12-27T00:00:00Z',
        subject: 'root',
      },
    ];
    const tags = [{ name: 'v1.0.0', sha: c2, date: '2026-12-28T00:00:00Z', message: '' }];

    const customIndex = buildIssueGitIndex({ commits, tags, branchRules });
    assert.equal(customIndex.unreleasedCommitCount, 1);
    assert.equal(customIndex.issues['22'].hasUnreleasedCommits, true);
    assert.equal(customIndex.issues['11'].releaseTag, 'v1.0.0');
    assert.equal(customIndex.issues['2'], undefined);
    assert.equal(customIndex.issues['1'], undefined);

    // Fallback when custom branch names do not exist in commits
    const fallbackIndex = buildIssueGitIndex({
      commits: commits.map((c) =>
        c.sha === c2
          ? {
              ...c,
              refs: [
                { type: 'branch', name: 'main' },
                { type: 'tag', name: 'v1.0.0' },
              ],
            }
          : c,
      ),
      tags,
      branchRules: { devBranch: 'missing-dev', mainBranch: 'missing-main' },
    });
    assert.equal(fallbackIndex.issues['11'].releaseTag, 'v1.0.0');
  });
});
