import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSidecarServer } from '../sidecars/workspace-hub/server.mjs';
import {
  classifyCommand,
  classifyMcpToolName,
  classifyToolUse,
  createAgentEventWatcher,
  getAgentEventsDir,
  recordAgentHookEvent,
} from '../src/agent-events.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function listEventFiles(dataDir) {
  const dir = getAgentEventsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.json'));
}

function readEvents(dataDir) {
  const dir = getAgentEventsDir(dataDir);
  return listEventFiles(dataDir).map((n) => JSON.parse(readFileSync(join(dir, n), 'utf-8')));
}

describe('agent-events classification', () => {
  it('hooks.json configures PostToolUse with grouped matcher for git/gh/mcp and file edit tools', () => {
    const hooksConfig = JSON.parse(readFileSync(join(ROOT, 'hooks.json'), 'utf-8'));
    const entry = hooksConfig['devflow-session-tracker'];
    assert.ok(entry, 'devflow-session-tracker hook must exist');
    assert.ok(Array.isArray(entry.PostToolUse) && entry.PostToolUse.length > 0);
    for (const group of entry.PostToolUse) {
      assert.equal(typeof group.matcher, 'string');
      assert.ok(Array.isArray(group.hooks) && group.hooks.length > 0);
      assert.ok(group.hooks.some((h) => String(h.command || '').includes('agent-event.mjs')));
    }
    const matcherRe = new RegExp(`^(?:${entry.PostToolUse[0].matcher})$`);
    assert.equal(matcherRe.test('run_command'), true);
    assert.equal(matcherRe.test('call_mcp_tool'), true);
    assert.equal(matcherRe.test('github/issue_write'), true);
    assert.equal(matcherRe.test('write_file'), true);
    assert.equal(matcherRe.test('edit_file'), true);
    assert.equal(matcherRe.test('multi_edit'), true);
    assert.equal(matcherRe.test('write_to_file'), true);
    assert.equal(matcherRe.test('replace_file_content'), true);
    assert.equal(matcherRe.test('delete_file'), true);
    assert.equal(matcherRe.test('apply_patch'), true);
    assert.equal(matcherRe.test('filesystem/write_file'), true);
    assert.equal(matcherRe.test('read_file'), false);
    assert.equal(matcherRe.test('view_file'), false);
    assert.equal(matcherRe.test('list_dir'), false);
    assert.equal(matcherRe.test('grep_search'), false);
    assert.equal(matcherRe.test('update_focus'), false);
  });

  it('detects gh issue / pr mutations and ignores read-only gh commands', () => {
    assert.deepEqual(classifyCommand('gh issue close 12', '/w'), {
      kinds: ['issues'],
      cwd: '/w',
      repoSlug: null,
      issueNumber: 12,
      mentioned: true,
    });
    assert.equal(classifyCommand('gh issue edit #7 --body "x"', '/w').issueNumber, 7);
    assert.equal(
      classifyCommand('gh issue comment https://github.com/o/r/issues/31 -b hi', '/w').issueNumber,
      31,
    );
    const created = classifyCommand(
      'gh issue create --title "[기능] 새 기능" --body-file - -R octo/demo',
      '/w',
    );
    assert.deepEqual(created.kinds, ['issues']);
    assert.equal(created.repoSlug, 'octo/demo');
    assert.equal(created.issueNumber, null);
    assert.equal(
      classifyCommand('gh issue close 3 --repo=https://github.com/a/b.git', '/w').repoSlug,
      'a/b',
    );
    assert.deepEqual(classifyCommand('gh pr merge 5 --squash', '/w').kinds, ['git', 'issues']);
    assert.deepEqual(classifyCommand('gh api repos/o/r/issues/4 -X PATCH', '/w').kinds, ['issues']);

    // Read-only: no refresh now, but remembered for the turn-end refresh
    const viewed = classifyCommand('gh issue view 12', '/w');
    assert.deepEqual(viewed.kinds, []);
    assert.equal(viewed.mentioned, true);
    assert.deepEqual(classifyCommand('gh issue list --state open', '/w').kinds, []);
    assert.equal(classifyCommand('npm test', '/w'), null);
  });

  it('detects git state changes through chains, cd, -C and env prefixes', () => {
    assert.deepEqual(classifyCommand('git add -A && git commit -m "feat: x (#3)"', '/w').kinds, [
      'git',
    ]);
    assert.equal(classifyCommand('cd sub && git merge feat/x', '/w').cwd, '/w/sub');
    assert.equal(classifyCommand('git -C ../other checkout dev', '/w/a').cwd, '/w/other');
    assert.deepEqual(classifyCommand('GIT_EDITOR=true git rebase --continue', '/w').kinds, ['git']);
    assert.deepEqual(classifyCommand('git status && git log --oneline -5', '/w').kinds, []);
    // Text inside quotes is not a command
    assert.equal(classifyCommand('echo "git commit; gh issue close 1"', '/w'), null);

    const both = classifyCommand(
      'git checkout dev && git merge feat/#12-x && gh issue close 12 -c "done"',
      '/w',
    );
    assert.deepEqual(both.kinds, ['git', 'issues']);
    assert.equal(both.issueNumber, 12);

    // Two different issues in one command: refresh all, not one
    assert.equal(classifyCommand('gh issue close 1 && gh issue close 2', '/w').issueNumber, null);

    // create-issue multiline heredoc & finish-issue command sequences
    const heredocCreate = classifyCommand(
      `gh issue create --title "[기능] 자동 갱신" --body-file - <<'EOF'\n## 왜 하나요?\n- 테스트\nEOF`,
      '/w',
    );
    assert.deepEqual(heredocCreate.kinds, ['issues']);
    assert.equal(heredocCreate.issueNumber, null);

    const finishBranchCommit = classifyCommand(
      'git checkout -b feat/#15-sync && git add -A && git commit -m "fix: sync (#15)"',
      '/w',
    );
    assert.deepEqual(finishBranchCommit.kinds, ['git']);

    const finishEditClose = classifyCommand(
      'gh issue edit 15 --body "## 완료" && gh issue close 15 --comment "Merged into dev"',
      '/w',
    );
    assert.deepEqual(finishEditClose.kinds, ['issues']);
    assert.equal(finishEditClose.issueNumber, 15);
  });

  it('classifies GitHub MCP tools by name', () => {
    assert.deepEqual(classifyMcpToolName('github/issue_write'), {
      kinds: ['issues'],
      mentioned: true,
    });
    assert.deepEqual(classifyMcpToolName('add_issue_comment').kinds, ['issues']);
    assert.deepEqual(classifyMcpToolName('merge_pull_request').kinds, ['issues', 'git']);
    assert.equal(classifyMcpToolName('github/get_issue'), null);
    assert.equal(classifyMcpToolName('list_issues'), null);
    assert.equal(classifyMcpToolName('issue_read'), null);
    assert.equal(classifyMcpToolName('view_file'), null);
  });

  it('reads run_command style payloads, including the tool cwd', () => {
    const hit = classifyToolUse({
      hookEventName: 'PostToolUse',
      conversationId: 'conv-1',
      workspacePaths: ['/ws'],
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'gh issue close 9', Cwd: '/ws/app' },
      },
      result: 'Closed issue #9',
    });
    assert.deepEqual(hit.kinds, ['issues']);
    assert.equal(hit.cwd, '/ws/app');
    assert.equal(hit.issueNumber, 9);
    assert.equal(hit.conversationId, 'conv-1');

    const nested = classifyToolUse({
      postToolHookArgs: {
        toolCall: { name: 'shell', args: JSON.stringify({ command: 'git push' }) },
      },
      cwd: '/ws',
    });
    assert.deepEqual(nested.kinds, ['git']);
    assert.equal(nested.cwd, '/ws');

    const mcp = classifyToolUse({
      toolCall: { name: 'github/issue_write', args: { owner: 'o', repo: 'r', issue_number: 4 } },
      workspacePaths: ['/ws'],
    });
    assert.equal(mcp.repoSlug, 'o/r');
    assert.equal(mcp.issueNumber, 4);

    const wrappedMcp = classifyToolUse({
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'github',
          ToolName: 'issue_write',
          Arguments: { owner: 'o', repo: 'r', issue_number: 5 },
        },
      },
      workspacePaths: ['/ws'],
    });
    assert.deepEqual(wrappedMcp.kinds, ['issues']);
    assert.equal(wrappedMcp.repoSlug, 'o/r');
    assert.equal(wrappedMcp.issueNumber, 5);

    assert.equal(classifyToolUse({ toolCall: { name: 'view_file', args: { path: '/x' } } }), null);
    assert.equal(classifyToolUse({ hookEventName: 'PostToolUse' }), null);
  });

  it('distinguishes working-tree-only git commands from ref-moving and read-only git commands', () => {
    for (const cmd of [
      'git add -A',
      'git restore src/a.js',
      'git restore --staged src/a.js',
      'git rm a.js',
      'git mv a.js b.js',
      'git clean -fd',
      'git apply fix.patch',
      'git checkout -- src/a.js',
      'git reset HEAD src/a.js',
    ]) {
      const hit = classifyCommand(cmd, '/w');
      assert.deepEqual(hit.kinds, ['git'], `expected git kind for: ${cmd}`);
      assert.equal(hit.refsChanged, false, `expected refsChanged=false for: ${cmd}`);
      assert.equal(hit.workingTreeChanged, true, `expected workingTreeChanged=true for: ${cmd}`);
      assert.equal(hit.mentioned, false, `expected mentioned=false for: ${cmd}`);
    }

    for (const cmd of [
      'git commit -m "x"',
      'git add -A && git commit -m "x"',
      'git checkout -b feat/#2-x',
      'git switch main',
      'git merge feat/x',
      'git rebase main',
      'git reset --hard HEAD~1',
      'git tag 0.2.0',
      'git branch -d feat/x',
      'gh pr merge 5 --squash',
    ]) {
      const hit = classifyCommand(cmd, '/w');
      assert.ok(hit.kinds.includes('git'), `expected git kind for: ${cmd}`);
      assert.equal(hit.refsChanged, true, `expected refsChanged=true for: ${cmd}`);
      assert.equal(hit.workingTreeChanged, true, `expected workingTreeChanged=true for: ${cmd}`);
    }

    for (const cmd of [
      'git status',
      'git diff',
      'git log -5',
      'git branch --show-current',
      'git tag -l',
      'git stash list',
      'git add -n .',
    ]) {
      const hit = classifyCommand(cmd, '/w');
      assert.deepEqual(hit.kinds, [], `expected empty kinds for: ${cmd}`);
      assert.equal(hit.mentioned, false, `expected mentioned=false for: ${cmd}`);
    }
  });

  it('classifies file mutation tools and filters internal Antigravity conversation/artifact paths', () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'devflow-appdata-filter-'));
    const wsDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-ws-filter-')));
    try {
      const artifactDir = join(wsDir, '.gemini', 'antigravity', 'artifacts');
      const brainScratch = join(appDataDir, 'brain', 'conv-1', 'scratch');
      const convDir = join(appDataDir, 'conversations', 'conv-1');
      const transcriptPath = join(appDataDir, 'transcript.jsonl');
      mkdirSync(artifactDir, { recursive: true });
      mkdirSync(brainScratch, { recursive: true });
      mkdirSync(convDir, { recursive: true });

      const base = {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-1',
        workspacePaths: [wsDir],
        artifactDirectoryPath: artifactDir,
        transcriptPath,
      };

      const writeHit = classifyToolUse(
        {
          ...base,
          toolCall: { name: 'write_file', args: { Path: join(wsDir, 'src', 'a.mjs') } },
        },
        { appDataDir },
      );
      assert.deepEqual(writeHit.kinds, ['git']);
      assert.equal(writeHit.refsChanged, false);
      assert.equal(writeHit.workingTreeChanged, true);
      assert.equal(writeHit.mentioned, false);
      assert.deepEqual(writeHit.targetPaths, [join(wsDir, 'src', 'a.mjs')]);

      // `Target` is replacement text in edit_file, never a file path
      const editHit = classifyToolUse(
        {
          ...base,
          toolCall: {
            name: 'edit_file',
            args: {
              Path: join(wsDir, 'src', 'b.mjs'),
              Edits: [{ Target: join(artifactDir, 'not-a-path.md'), Replacement: 'updated' }],
            },
          },
        },
        { appDataDir },
      );
      assert.deepEqual(editHit.kinds, ['git']);
      assert.deepEqual(editHit.targetPaths, [join(wsDir, 'src', 'b.mjs')]);

      for (const toolCall of [
        { name: 'write_to_file', args: { TargetFile: join(wsDir, 'c.ts') } },
        { name: 'replace_file_content', args: { TargetFile: join(wsDir, 'd.ts') } },
        { name: 'delete_file', args: { path: join(wsDir, 'e.ts') } },
        {
          name: 'apply_patch',
          args: {
            patch: `*** Begin Patch\n*** Update File: src/f.ts\n@@\n-a\n+b\n*** End Patch`,
          },
        },
      ]) {
        const hit = classifyToolUse({ ...base, toolCall }, { appDataDir });
        assert.deepEqual(hit.kinds, ['git'], `expected git kind for ${toolCall.name}`);
        assert.equal(hit.refsChanged, false);
        assert.equal(hit.workingTreeChanged, true);
        assert.equal(hit.mentioned, false);
      }

      // Internal Antigravity paths are ignored
      for (const ignoredPath of [
        join(artifactDir, 'plan.md'),
        join(brainScratch, 'note.md'),
        join(convDir, 'doc.md'),
        `file://${join(brainScratch, 'uri.md')}`,
        transcriptPath,
      ]) {
        const ignored = classifyToolUse(
          {
            ...base,
            toolCall: { name: 'write_file', args: { Path: ignoredPath } },
          },
          { appDataDir },
        );
        assert.equal(ignored, null, `expected ignored path: ${ignoredPath}`);
      }

      // Multi-file patch touching both an artifact file and a project file keeps only the project file
      const mixed = classifyToolUse(
        {
          ...base,
          toolCall: {
            name: 'apply_patch',
            args: {
              patch: [
                '*** Begin Patch',
                `*** Add File: ${join(artifactDir, 'scratch.md')}`,
                '+internal',
                `*** Update File: ${join(wsDir, 'src', 'real.mjs')}`,
                '+real',
                '*** End Patch',
              ].join('\n'),
            },
          },
        },
        { appDataDir },
      );
      assert.deepEqual(mixed.targetPaths, [join(wsDir, 'src', 'real.mjs')]);
    } finally {
      rmSync(appDataDir, { recursive: true, force: true });
      rmSync(wsDir, { recursive: true, force: true });
    }
  });
});

describe('agent-events hook recording', () => {
  let dataDir;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-agent-events-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('writes an event per mutation and one turn-end event when Git/GitHub was touched', () => {
    const base = { conversationId: 'conv-1', workspacePaths: ['/ws'] };
    assert.equal(
      recordAgentHookEvent(
        {
          ...base,
          hookEventName: 'PostToolUse',
          toolCall: { name: 'view_file', args: { path: 'a' } },
        },
        { dataDir },
      ),
      null,
    );
    assert.equal(listEventFiles(dataDir).length, 0);
    // A Stop with nothing Git/GitHub-related this turn writes nothing
    assert.equal(recordAgentHookEvent({ ...base, hookEventName: 'Stop' }, { dataDir }), null);

    // Read-only gh: no event yet, but the turn is marked
    recordAgentHookEvent(
      {
        ...base,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gh issue view 2' } },
      },
      { dataDir },
    );
    assert.equal(listEventFiles(dataDir).length, 0);

    // Failed tool calls do not trigger spurious refreshes
    assert.equal(
      recordAgentHookEvent(
        {
          ...base,
          hookEventName: 'PostToolUse',
          error: 'exit status 1',
          toolCall: { name: 'run_command', args: { CommandLine: 'gh issue close 2' } },
        },
        { dataDir },
      ),
      null,
    );
    assert.equal(listEventFiles(dataDir).length, 0);

    const ev = recordAgentHookEvent(
      {
        ...base,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gh issue close 2' } },
      },
      { dataDir },
    );
    assert.equal(ev.type, 'tool-use');
    assert.deepEqual(
      readEvents(dataDir).map((e) => [e.type, e.issueNumber]),
      [['tool-use', 2]],
    );

    const stop = recordAgentHookEvent({ ...base, hookEventName: 'Stop' }, { dataDir });
    assert.equal(stop.type, 'turn-end');
    assert.deepEqual(stop.kinds, ['git', 'issues']);
    assert.equal(stop.cwd, '/ws');
    // The marker is consumed: the next Stop is quiet again
    assert.equal(recordAgentHookEvent({ ...base, hookEventName: 'Stop' }, { dataDir }), null);
    // Unsafe conversation ids never become file names
    assert.equal(
      recordAgentHookEvent({ conversationId: '../x', hookEventName: 'Stop' }, { dataDir }),
      null,
    );
  });

  it('does not write pending turn-end marker for read-only or working-tree-only git commands and file edits', () => {
    const base = { conversationId: 'conv-quiet', workspacePaths: ['/ws'] };
    recordAgentHookEvent(
      {
        ...base,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'git add -n .' } },
      },
      { dataDir },
    );
    assert.equal(listEventFiles(dataDir).length, 0);
    assert.equal(recordAgentHookEvent({ ...base, hookEventName: 'Stop' }, { dataDir }), null);

    const fileEv = recordAgentHookEvent(
      {
        ...base,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'write_file', args: { Path: '/ws/src/index.mjs' } },
      },
      { dataDir },
    );
    assert.equal(fileEv.type, 'tool-use');
    assert.equal(fileEv.refsChanged, false);
    assert.equal(fileEv.workingTreeChanged, true);
    assert.deepEqual(fileEv.targetPaths, ['/ws/src/index.mjs']);
    assert.equal(recordAgentHookEvent({ ...base, hookEventName: 'Stop' }, { dataDir }), null);
  });

  it('the hook script always answers {} and records events from stdin', () => {
    const payload = {
      hookEventName: 'PostToolUse',
      conversationId: 'conv-2',
      workspacePaths: ['/ws'],
      toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x' } },
    };
    const out = execFileSync('node', [join(ROOT, 'scripts', 'agent-event.mjs')], {
      input: JSON.stringify(payload),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf-8',
    });
    assert.equal(out.trim(), '{}');
    assert.deepEqual(
      readEvents(dataDir).map((e) => e.kinds),
      [['git']],
    );

    const bad = execFileSync('node', [join(ROOT, 'scripts', 'agent-event.mjs')], {
      input: 'not json',
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf-8',
    });
    assert.equal(bad.trim(), '{}');
  });

  it('the watcher consumes fresh events and drops stale ones', async () => {
    const clock = 1_000_000;
    const seen = [];
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gh issue close 1' } },
      },
      { dataDir, now: () => clock - 120_000 },
    );
    const watcher = createAgentEventWatcher({
      dataDir,
      onEvent: (e) => seen.push(e),
      debounceMs: 10,
      now: () => clock,
    });
    watcher.start();
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gh issue close 5' } },
      },
      { dataDir, now: () => clock },
    );
    const deadline = Date.now() + 2000;
    while (seen.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    watcher.close();
    assert.deepEqual(
      seen.map((e) => e.issueNumber),
      [5],
    );
    assert.equal(listEventFiles(dataDir).length, 0);
  });
});

describe('sidecar refresh on agent events', () => {
  let dataDir;
  let appDataDir;
  let repoDir;
  let instance;
  let port;
  let getIssueGitIndexCalls;
  const token = 'agent-events-token';

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-agent-sidecar-'));
    appDataDir = mkdtempSync(join(tmpdir(), 'devflow-agent-appdata-'));
    repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-agent-repo-')));
    getIssueGitIndexCalls = 0;
    instance = createSidecarServer({
      port: 0,
      token,
      dataDir,
      appDataDir,
      watchGit: false,
      agentEventDebounceMs: 20,
      git: {
        resolveGitRepo: async () => ({
          isGitRepo: true,
          repoPath: repoDir,
          branch: 'main',
          headSha: 'deadbeef1234',
          shortSha: 'deadbee',
          isMerge: false,
          dirtyCount: 0,
          remoteSlug: 'owner/demo',
        }),
        getIssueGitIndex: async () => {
          getIssueGitIndexCalls += 1;
          return { tags: [], unreleasedCommitCount: 0, issues: {}, commitsBySha: {} };
        },
      },
      github: {
        listIssues: async () => [],
      },
    });
    port = (await instance.start()).port;
  });

  afterEach(async () => {
    await instance.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appDataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('turns hook events into issues and git updates surfaced via GET /api/sync', async () => {
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'X-Sidecar-Token': token };

    const initial = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
        { headers },
      )
    ).json();

    // The agent closes an issue from a subfolder, then merges: one batch, both refreshes
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-9',
        workspacePaths: [repoDir],
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'gh issue close 12 && git merge feat/x', Cwd: repoDir },
        },
      },
      { dataDir },
    );

    let synced = null;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const candidate = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${initial.gitRev}&sinceIssuesRev=${initial.issuesRev}`,
          { headers },
        )
      ).json();
      if (candidate.changed.issues && candidate.changed.git) {
        synced = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(synced, 'expected /api/sync to surface both issues and git changes');
    assert.equal(synced.gitChange.refsChanged, true);
    assert.equal(synced.issuesInvalidated.remoteSlug, 'owner/demo');
    assert.equal(synced.issuesInvalidated.issueNumber, 12);

    // `--repo` naming another repo does not trigger issues refresh for `owner/demo`, only `other/repo`
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'gh issue create -t x -R other/repo', Cwd: repoDir },
        },
      },
      { dataDir },
    );
    let otherSnap = null;
    const deadline2 = Date.now() + 3000;
    while (Date.now() < deadline2) {
      const candidate = instance.syncState.getSnapshot({
        remoteSlug: 'other/repo',
        sinceIssuesRev: synced.issuesRev,
      });
      if (candidate.issuesRev > synced.issuesRev) {
        otherSnap = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(otherSnap, 'expected other/repo slug to receive issue invalidation');
    assert.equal(otherSnap.issuesInvalidated.remoteSlug, 'other/repo');
    assert.equal(otherSnap.issuesInvalidated.issueNumber, null);

    const demoAfter = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${synced.gitRev}&sinceIssuesRev=${synced.issuesRev}`,
        { headers },
      )
    ).json();
    assert.equal(demoAfter.changed.issues, false);
  });

  it('refreshes only working tree on file edits and git add without invalidating git-links cache', async () => {
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'X-Sidecar-Token': token };
    const srcDir = join(repoDir, 'src');
    const artifactDir = join(repoDir, '.gemini', 'antigravity', 'artifacts');
    const brainDir = join(appDataDir, 'brain', 'conv-1');
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(artifactDir, { recursive: true });
    mkdirSync(brainDir, { recursive: true });
    const appFile = join(srcDir, 'app.mjs');
    writeFileSync(appFile, 'export const v = 1;\n');

    // Warm issueGitLinksCache
    const links1 = await (
      await fetch(`${base}/api/issues/git-links?repoPath=${encodeURIComponent(repoDir)}`, {
        headers,
      })
    ).json();
    assert.equal(links1.cached, false);
    assert.equal(getIssueGitIndexCalls, 1);

    const initial = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=0&sinceIssuesRev=0`,
        { headers },
      )
    ).json();

    // 1. Agent writes/edits project file and stages it -> workingTreeChanged=true, refsChanged=false
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-file',
        workspacePaths: [repoDir],
        artifactDirectoryPath: artifactDir,
        toolCall: { name: 'edit_file', args: { Path: appFile } },
      },
      { dataDir, appDataDir },
    );
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-file',
        workspacePaths: [repoDir],
        artifactDirectoryPath: artifactDir,
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'git add src/app.mjs', Cwd: repoDir },
        },
      },
      { dataDir, appDataDir },
    );

    let afterFileEdit = null;
    const deadline1 = Date.now() + 3000;
    while (Date.now() < deadline1) {
      const candidate = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${initial.gitRev}&sinceIssuesRev=${initial.issuesRev}`,
          { headers },
        )
      ).json();
      if (candidate.changed.git) {
        afterFileEdit = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(afterFileEdit, 'expected /api/sync to report working-tree git change');
    assert.equal(afterFileEdit.gitChange.workingTreeChanged, true);
    assert.equal(afterFileEdit.gitChange.refsChanged, false);

    // issueGitLinksCache must still be warm
    const links2 = await (
      await fetch(`${base}/api/issues/git-links?repoPath=${encodeURIComponent(repoDir)}`, {
        headers,
      })
    ).json();
    assert.equal(links2.cached, true);
    assert.equal(getIssueGitIndexCalls, 1);

    // 2. Internal artifact / brain file edits are ignored completely
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-1',
        workspacePaths: [repoDir],
        artifactDirectoryPath: artifactDir,
        toolCall: { name: 'write_file', args: { Path: join(artifactDir, 'plan.md') } },
      },
      { dataDir, appDataDir },
    );
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-1',
        workspacePaths: [repoDir],
        artifactDirectoryPath: artifactDir,
        toolCall: { name: 'write_file', args: { Path: join(brainDir, 'task.md') } },
      },
      { dataDir, appDataDir },
    );
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(listEventFiles(dataDir).length, 0);
    const afterInternal = await (
      await fetch(
        `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${afterFileEdit.gitRev}&sinceIssuesRev=${afterFileEdit.issuesRev}`,
        { headers },
      )
    ).json();
    assert.equal(afterInternal.changed.git, false);

    // 3. Ref-moving commit sets refsChanged=true and invalidates issueGitLinksCache
    recordAgentHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-file',
        workspacePaths: [repoDir],
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'git commit -m "feat: refresh (#2)"', Cwd: repoDir },
        },
      },
      { dataDir, appDataDir },
    );

    let afterCommit = null;
    const deadline2 = Date.now() + 3000;
    while (Date.now() < deadline2) {
      const candidate = await (
        await fetch(
          `${base}/api/sync?repoPath=${encodeURIComponent(repoDir)}&sinceGitRev=${afterFileEdit.gitRev}&sinceIssuesRev=${afterFileEdit.issuesRev}`,
          { headers },
        )
      ).json();
      if (candidate.changed.git) {
        afterCommit = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(afterCommit, 'expected /api/sync to report commit git change');
    assert.equal(afterCommit.gitChange.refsChanged, true);

    const links3 = await (
      await fetch(`${base}/api/issues/git-links?repoPath=${encodeURIComponent(repoDir)}`, {
        headers,
      })
    ).json();
    assert.equal(links3.cached, false);
    assert.equal(getIssueGitIndexCalls, 2);
  });
});
