import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMPLETED_DRIVE_PREFIX,
  formatCompletedDriveFileName,
  formatIssueDriveKey,
  getIssueDriveLink,
  listIssueDriveLinks,
  loadIssueDriveLinks,
  markIssueDriveLinkCompleted,
  normalizeIssueNumber,
  normalizeRepoSlug,
  parseIssueDriveRef,
  removeIssueDriveLink,
  resolveRepoSlugFromCwd,
  setIssueDriveLink,
} from '../src/issue-drive-links.mjs';
import { getIssueDriveLinksPath } from '../src/paths.mjs';

const REPO_ROOT = process.cwd();
const CLI_SCRIPT = join(REPO_ROOT, 'scripts', 'issue-drive-links.mjs');

function runCli(args, { cwd = REPO_ROOT, env = {} } = {}) {
  const stdout = execFileSync(process.execPath, [CLI_SCRIPT, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf-8',
  });
  return JSON.parse(stdout);
}

describe('issue-drive-links helpers', () => {
  it('resolves issue_drive_links.json path with explicit dataDir, PLUGIN_DATA, and ANTIGRAVITY_APP_DATA_DIR', () => {
    const customDir = join(tmpdir(), 'devflow-custom-data');
    assert.equal(getIssueDriveLinksPath(customDir), join(customDir, 'issue_drive_links.json'));

    const origPluginData = process.env.PLUGIN_DATA;
    const origDevflowData = process.env.DEVFLOW_DATA_DIR;
    const origAppData = process.env.ANTIGRAVITY_APP_DATA_DIR;
    try {
      delete process.env.DEVFLOW_DATA_DIR;
      process.env.PLUGIN_DATA = '/tmp/devflow-plugin-data-test';
      assert.equal(
        getIssueDriveLinksPath(),
        '/tmp/devflow-plugin-data-test/issue_drive_links.json',
      );

      delete process.env.PLUGIN_DATA;
      process.env.ANTIGRAVITY_APP_DATA_DIR = '/tmp/devflow-app-data-test';
      assert.equal(
        getIssueDriveLinksPath(),
        '/tmp/devflow-app-data-test/plugin_data/dev-flow/issue_drive_links.json',
      );
    } finally {
      if (origPluginData === undefined) delete process.env.PLUGIN_DATA;
      else process.env.PLUGIN_DATA = origPluginData;
      if (origDevflowData === undefined) delete process.env.DEVFLOW_DATA_DIR;
      else process.env.DEVFLOW_DATA_DIR = origDevflowData;
      if (origAppData === undefined) delete process.env.ANTIGRAVITY_APP_DATA_DIR;
      else process.env.ANTIGRAVITY_APP_DATA_DIR = origAppData;
    }
  });

  it('normalizes repository slugs, issue numbers, keys, references, and completed filenames', () => {
    assert.equal(normalizeRepoSlug('Li-K-Api/Dev-Flow'), 'li-k-api/dev-flow');
    assert.equal(normalizeRepoSlug('li-k-api/dev-flow.git'), 'li-k-api/dev-flow');
    assert.equal(normalizeRepoSlug('git@github.com:Li-K-Api/Dev-Flow.git'), 'li-k-api/dev-flow');
    assert.equal(
      normalizeRepoSlug('https://github.com/Li-K-Api/Dev-Flow/issues/7?tab=1'),
      'li-k-api/dev-flow',
    );
    assert.equal(normalizeRepoSlug('../bad'), null);
    assert.equal(normalizeRepoSlug('owner/..'), null);
    assert.equal(normalizeRepoSlug('just-a-name'), null);

    assert.equal(normalizeIssueNumber(7), 7);
    assert.equal(normalizeIssueNumber('7'), 7);
    assert.equal(normalizeIssueNumber('#7'), 7);
    assert.equal(normalizeIssueNumber('li-k-api/dev-flow#42'), 42);
    assert.equal(normalizeIssueNumber('https://github.com/li-k-api/dev-flow/issues/99'), 99);
    assert.equal(normalizeIssueNumber(0), null);
    assert.equal(normalizeIssueNumber(-3), null);
    assert.equal(normalizeIssueNumber(1.5), null);
    assert.equal(normalizeIssueNumber('abc'), null);

    assert.equal(formatIssueDriveKey('Li-K-Api/Dev-Flow', '#7'), 'li-k-api/dev-flow#7');
    assert.deepEqual(parseIssueDriveRef('Li-K-Api/Dev-Flow#7'), {
      key: 'li-k-api/dev-flow#7',
      repo: 'li-k-api/dev-flow',
      issueNumber: 7,
    });
    assert.deepEqual(
      parseIssueDriveRef({
        repo: 'li-k-api/dev-flow',
        issueUrl: 'https://github.com/Li-K-Api/Dev-Flow/issues/12',
      }),
      {
        key: 'li-k-api/dev-flow#12',
        repo: 'li-k-api/dev-flow',
        issueNumber: 12,
      },
    );

    assert.throws(
      () =>
        parseIssueDriveRef({
          repo: 'other/repo',
          issueUrl: 'https://github.com/li-k-api/dev-flow/issues/7',
        }),
      /Repository slug mismatch/,
    );
    assert.throws(() => formatIssueDriveKey('invalid', 7), /Invalid repository slug/);
    assert.throws(() => formatIssueDriveKey('li-k-api/dev-flow', 0), /Invalid issue number/);

    assert.equal(formatCompletedDriveFileName('메모.md'), `${COMPLETED_DRIVE_PREFIX}메모.md`);
    assert.equal(
      formatCompletedDriveFileName(`${COMPLETED_DRIVE_PREFIX}메모.md`),
      `${COMPLETED_DRIVE_PREFIX}메모.md`,
    );
    assert.throws(() => formatCompletedDriveFileName(''), /fileName/);
    assert.throws(() => formatCompletedDriveFileName('bad\nname.md'), /control/);
  });

  it('resolves repository slug from git origin remote safely', () => {
    const slug = resolveRepoSlugFromCwd('/fake', () => 'git@github.com:Li-K-Api/Dev-Flow.git\n');
    assert.equal(slug, 'li-k-api/dev-flow');
    const missing = resolveRepoSlugFromCwd('/fake', () => {
      throw new Error('no remote');
    });
    assert.equal(missing, null);
  });
});

describe('issue-drive-links store', () => {
  let dataDir;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-drive-links-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists, retrieves, updates, lists, completes, and removes mappings cleanly', () => {
    const storePath = getIssueDriveLinksPath(dataDir);
    assert.deepEqual(loadIssueDriveLinks({ dataDir }), { version: 1, links: {} });

    let nowMs = Date.parse('2026-12-27T01:00:00.000Z');
    const saved = setIssueDriveLink(
      {
        repo: 'Li-K-Api/Dev-Flow',
        issueNumber: 7,
        fileId: 'drive-file-7',
        fileName: '드라이브 문서.md',
      },
      { dataDir, now: () => nowMs },
    );

    assert.equal(saved.key, 'li-k-api/dev-flow#7');
    assert.equal(saved.completed, false);
    assert.equal(saved.completedAt, null);

    const disk = JSON.parse(readFileSync(storePath, 'utf-8'));
    assert.equal(disk.version, 1);
    assert.equal(disk.links['li-k-api/dev-flow#7'].fileId, 'drive-file-7');
    assert.equal(disk.links['li-k-api/dev-flow#7'].fileName, '드라이브 문서.md');

    // Case-insensitive lookup across sessions
    const loaded = getIssueDriveLink('li-k-api/dev-flow#7', { dataDir });
    assert.equal(loaded?.fileId, 'drive-file-7');

    // Updating the same fileId preserves createdAt
    nowMs += 60_000;
    const updated = setIssueDriveLink(
      {
        key: 'li-k-api/dev-flow#7',
        fileId: 'drive-file-7',
        fileName: '드라이브 문서 수정본.md',
      },
      { dataDir, now: () => nowMs },
    );
    assert.equal(updated.createdAt, '2026-12-27T01:00:00.000Z');
    assert.equal(updated.updatedAt, '2026-12-27T01:01:00.000Z');

    // Second issue & other repo coexist without clobbering
    setIssueDriveLink(
      {
        repo: 'li-k-api/dev-flow',
        issueNumber: 12,
        fileId: 'drive-file-12',
        fileName: '두 번째 문서.md',
      },
      { dataDir, now: () => nowMs },
    );
    setIssueDriveLink(
      {
        repo: 'li-k-api/other-repo',
        issueNumber: 3,
        fileId: 'drive-file-other',
        fileName: '다른 저장소.md',
      },
      { dataDir, now: () => nowMs },
    );

    assert.equal(listIssueDriveLinks({ dataDir }).length, 3);
    assert.deepEqual(
      listIssueDriveLinks({ repo: 'Li-K-Api/Dev-Flow', dataDir }).map((e) => e.issueNumber),
      [7, 12],
    );

    // Mark complete idempotently
    nowMs += 60_000;
    const done1 = markIssueDriveLinkCompleted('li-k-api/dev-flow#7', {
      dataDir,
      now: () => nowMs,
    });
    assert.equal(done1?.completed, true);
    assert.equal(done1?.fileName, '[완료]_드라이브 문서 수정본.md');
    assert.equal(done1?.completedAt, '2026-12-27T01:02:00.000Z');

    nowMs += 60_000;
    const done2 = markIssueDriveLinkCompleted('li-k-api/dev-flow#7', {
      fileName: '[완료]_드라이브 문서 수정본.md',
      dataDir,
      now: () => nowMs,
    });
    assert.equal(done2?.fileName, '[완료]_드라이브 문서 수정본.md');
    assert.equal(done2?.completedAt, '2026-12-27T01:02:00.000Z');

    assert.equal(markIssueDriveLinkCompleted('li-k-api/dev-flow#999', { dataDir }), null);

    // Remove
    const removed = removeIssueDriveLink('li-k-api/dev-flow#12', { dataDir });
    assert.equal(removed.removed, true);
    assert.equal(getIssueDriveLink('li-k-api/dev-flow#12', { dataDir }), null);
    assert.equal(removeIssueDriveLink('li-k-api/dev-flow#12', { dataDir }).removed, false);
  });

  it('recovers gracefully from empty or malformed JSON and rejects invalid fileId/fileName', () => {
    const storePath = getIssueDriveLinksPath(dataDir);
    writeFileSync(storePath, '', 'utf-8');
    assert.deepEqual(loadIssueDriveLinks({ dataDir }), { version: 1, links: {} });

    writeFileSync(storePath, '{not valid json', 'utf-8');
    assert.deepEqual(loadIssueDriveLinks({ dataDir }), { version: 1, links: {} });

    assert.throws(
      () =>
        setIssueDriveLink(
          { repo: 'li-k-api/dev-flow', issueNumber: 7, fileId: '   ', fileName: 'ok.md' },
          { dataDir },
        ),
      /fileId/,
    );
    assert.throws(
      () =>
        setIssueDriveLink(
          { repo: 'li-k-api/dev-flow', issueNumber: 7, fileId: 'id-1', fileName: 'bad\rname.md' },
          { dataDir },
        ),
      /fileName/,
    );
  });
});

describe('issue-drive-links CLI cross-session flow', () => {
  let appDataDir;
  let pluginDataDir;
  let externalRepoDir;

  beforeEach(() => {
    appDataDir = mkdtempSync(join(tmpdir(), 'devflow-cli-app-'));
    pluginDataDir = join(appDataDir, 'plugin_data', 'dev-flow');
    externalRepoDir = mkdtempSync(join(tmpdir(), 'devflow-cli-ext-repo-'));
    execFileSync('git', ['init'], { cwd: externalRepoDir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:li-k-api/dev-flow.git'], {
      cwd: externalRepoDir,
      stdio: 'ignore',
    });
  });

  afterEach(() => {
    rmSync(appDataDir, { recursive: true, force: true });
    rmSync(externalRepoDir, { recursive: true, force: true });
  });

  it('links during create-issue-from-drive and resolves automatically in a new session cwd', () => {
    // Session 1: create-issue-from-drive records mapping via PLUGIN_DATA
    const setRes = runCli(
      [
        'set',
        '--issue-url',
        'https://github.com/li-k-api/dev-flow/issues/7',
        '--file-id',
        'drive_123',
        '--file-name',
        '새 대화 추적.md',
      ],
      {
        cwd: externalRepoDir,
        env: {
          PLUGIN_DATA: pluginDataDir,
          DEVFLOW_DATA_DIR: '',
          ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        },
      },
    );
    assert.equal(setRes.ok, true);
    assert.equal(setRes.link.key, 'li-k-api/dev-flow#7');
    assert.equal(setRes.storePath, join(pluginDataDir, 'issue_drive_links.json'));

    // Session 2: finish-issue in external git repo with PLUGIN_DATA unset and empty --data-dir ""
    const getRes = runCli(['get', '--issue', '7', '--data-dir', ''], {
      cwd: externalRepoDir,
      env: {
        PLUGIN_DATA: '',
        DEVFLOW_DATA_DIR: '',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      },
    });
    assert.equal(getRes.ok, true);
    assert.equal(getRes.found, true);
    assert.equal(getRes.link.fileId, 'drive_123');
    assert.equal(getRes.targetCompletedName, '[완료]_새 대화 추적.md');

    const completeRes = runCli(
      ['complete', '--issue', '7', '--file-name', '[완료]_새 대화 추적.md'],
      {
        cwd: externalRepoDir,
        env: {
          PLUGIN_DATA: '',
          DEVFLOW_DATA_DIR: '',
          ANTIGRAVITY_APP_DATA_DIR: appDataDir,
        },
      },
    );
    assert.equal(completeRes.ok, true);
    assert.equal(completeRes.found, true);
    assert.equal(completeRes.link.completed, true);
    assert.equal(completeRes.link.fileName, '[완료]_새 대화 추적.md');

    // Missing lookup exits 0 with found: false
    const missingRes = runCli(['get', '--issue', '999'], {
      cwd: externalRepoDir,
      env: {
        PLUGIN_DATA: '',
        DEVFLOW_DATA_DIR: '',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      },
    });
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.found, false);
    assert.equal(missingRes.link, null);

    // List and remove
    const listRes = runCli(['list', '--repo', 'li-k-api/dev-flow'], {
      cwd: externalRepoDir,
      env: {
        PLUGIN_DATA: '',
        DEVFLOW_DATA_DIR: '',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      },
    });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.links.length, 1);

    const removeRes = runCli(['remove', '--key', 'li-k-api/dev-flow#7'], {
      cwd: externalRepoDir,
      env: {
        PLUGIN_DATA: '',
        DEVFLOW_DATA_DIR: '',
        ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      },
    });
    assert.equal(removeRes.ok, true);
    assert.equal(removeRes.removed, true);
  });
});

describe('Drive skill contracts', () => {
  it('create-issue-from-drive preserves read-only Drive, pure issue body, and records mapping', () => {
    const skillPath = join(REPO_ROOT, 'skills', 'create-issue-from-drive', 'SKILL.md');
    const content = readFileSync(skillPath, 'utf-8');
    const resolvedScript = resolve(dirname(skillPath), '../../scripts/issue-drive-links.mjs');

    assert.equal(existsSync(resolvedScript), true);
    assert.ok(content.includes('../../scripts/issue-drive-links.mjs'));
    assert.ok(content.includes('gdrive readonly'));
    assert.ok(content.includes('never run `gdrive mutate'));
    assert.ok(content.includes('issue_drive_links.json'));
    assert.ok(content.includes('issue-drive-links.mjs" set'));
    assert.ok(content.includes('Never put Google Drive `fileId`'));
  });

  it('finish-issue queries saved mapping first, renames idempotently, and marks mapping complete', () => {
    const skillPath = join(REPO_ROOT, 'skills', 'finish-issue', 'SKILL.md');
    const content = readFileSync(skillPath, 'utf-8');
    const resolvedScript = resolve(dirname(skillPath), '../../scripts/issue-drive-links.mjs');

    assert.equal(existsSync(resolvedScript), true);
    assert.ok(content.includes('../../scripts/issue-drive-links.mjs'));
    assert.ok(content.includes('issue_drive_links.json'));
    assert.ok(content.includes('issue-drive-links.mjs" get'));
    assert.ok(content.includes('gdrive mutate rename'));
    assert.ok(content.includes('[완료]_'));
    assert.ok(content.includes('issue-drive-links.mjs" complete'));

    const getIdx = content.indexOf('issue-drive-links.mjs" get');
    const fallbackIdx = content.indexOf('ask the user directly whether there is a linked document');
    assert.ok(getIdx !== -1 && fallbackIdx !== -1 && getIdx < fallbackIdx);
  });
});
