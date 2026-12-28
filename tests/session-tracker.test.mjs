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
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { getAgentEventsDir, recordAgentHookEvent } from '../src/agent-events.mjs';
import { isAntigravityConversationPath } from '../src/paths.mjs';
import {
  getSessionsFilePath,
  loadSessionRegistry,
  recordHookSessionEvent,
  removeWorkspaceFromSessions,
  resolveActiveSession,
} from '../src/session-tracker.mjs';

describe('session-tracker', () => {
  let dataDir;
  let appDataDir;
  let repoA;
  let repoB;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'devflow-sess-data-'));
    appDataDir = mkdtempSync(join(tmpdir(), 'devflow-sess-app-'));
    repoA = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-repo-a-')));
    repoB = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-repo-b-')));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appDataDir, { recursive: true, force: true });
    rmSync(repoA, { recursive: true, force: true });
    rmSync(repoB, { recursive: true, force: true });
  });

  it('records hook events, sanitizes prompt previews, preserves fields on Stop, and prunes to 30 sessions', () => {
    assert.equal(recordHookSessionEvent({ conversationId: '../bad' }, { dataDir }), null);

    let tick = Date.parse('2026-11-25T10:00:00Z');
    const rec1 = recordHookSessionEvent(
      {
        conversationId: 'conv-1',
        workspacePaths: [repoA],
        transcriptPath: join(
          appDataDir,
          'brain',
          'conv-1',
          '.system_generated',
          'logs',
          'transcript.jsonl',
        ),
        modelName: 'gemini-4-neon-high',
        lastUserInput:
          '<USER_REQUEST>\n/plan   테스트   요청입니다\n</USER_REQUEST>\n<ADDITIONAL_METADATA>secret</ADDITIONAL_METADATA>',
        hookEventName: 'PreInvocation',
      },
      { dataDir, now: () => tick },
    );

    assert.equal(rec1.conversationId, 'conv-1');
    assert.equal(rec1.primaryWorkspace, repoA);
    assert.equal(rec1.lastPromptPreview, '/plan 테스트 요청입니다');

    tick += 1000;
    const stopRec = recordHookSessionEvent(
      {
        conversationId: 'conv-1',
        hookEventName: 'Stop',
      },
      { dataDir, now: () => tick },
    );
    assert.equal(stopRec.primaryWorkspace, repoA);
    assert.equal(stopRec.lastPromptPreview, '/plan 테스트 요청입니다');
    assert.equal(stopRec.lastEvent, 'Stop');

    // Prune beyond 30 sessions
    for (let i = 2; i <= 35; i += 1) {
      tick += 1000;
      recordHookSessionEvent(
        {
          conversationId: `conv-${i}`,
          workspacePaths: [i % 2 === 0 ? repoB : repoA],
          hookEventName: 'PreInvocation',
        },
        { dataDir, now: () => tick },
      );
    }

    const reg = loadSessionRegistry({ dataDir });
    assert.equal(reg.sessions.length, 30);
    assert.equal(reg.latestConversationId, 'conv-35');
    assert.equal(
      reg.sessions.some((s) => s.conversationId === 'conv-1'),
      false,
    );
  });

  it('resolves active session across explicit, workspace-match, hook-latest, and 24h transcript fallback', () => {
    const nowMs = Date.parse('2026-11-25T12:00:00Z');
    const subDirA = join(repoA, 'packages', 'web');
    mkdirSync(subDirA, { recursive: true });

    // 1. Transcript fallback when sessions.json is empty
    const convFallbackDir = join(appDataDir, 'brain', 'conv-cold', '.system_generated', 'logs');
    mkdirSync(convFallbackDir, { recursive: true });
    const coldTranscript = join(convFallbackDir, 'transcript.jsonl');
    writeFileSync(
      coldTranscript,
      `${JSON.stringify({
        step_index: 1,
        model: 'gemini-4-neon-high',
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 200,
      })}\n`,
    );
    const recentTime = new Date(nowMs - 60_000);
    utimesSync(coldTranscript, recentTime, recentTime);

    const coldResolved = resolveActiveSession({
      dataDir,
      appDataDir,
      mode: 'auto',
      now: () => nowMs,
    });
    assert.equal(coldResolved?.conversationId, 'conv-cold');
    assert.equal(coldResolved?.source, 'transcript-fallback');

    // Old transcript (> 24h) is ignored
    const oldTime = new Date(nowMs - 25 * 60 * 60 * 1000);
    utimesSync(coldTranscript, oldTime, oldTime);
    assert.equal(
      resolveActiveSession({ dataDir, appDataDir, mode: 'auto', now: () => nowMs }),
      null,
    );

    // 2. Hook sessions recorded for repoA (subdir) and repoB
    recordHookSessionEvent(
      {
        conversationId: 'conv-a',
        workspacePaths: [subDirA],
        transcriptPath: coldTranscript,
        lastUserInput: 'Fix repo A',
        hookEventName: 'PreInvocation',
      },
      { dataDir, now: () => nowMs - 5000 },
    );
    recordHookSessionEvent(
      {
        conversationId: 'conv-b',
        workspacePaths: [repoB],
        lastUserInput: 'Fix repo B',
        hookEventName: 'PreInvocation',
      },
      { dataDir, now: () => nowMs - 1000 },
    );

    // auto -> latest hook session (conv-b)
    const autoResolved = resolveActiveSession({
      dataDir,
      appDataDir,
      mode: 'auto',
      now: () => nowMs,
    });
    assert.equal(autoResolved?.conversationId, 'conv-b');
    assert.equal(autoResolved?.source, 'hook-latest');

    // workspace lock on repoA -> matches conv-a even though it was opened in a subdir
    const wsResolved = resolveActiveSession({
      dataDir,
      appDataDir,
      repoPath: repoA,
      mode: 'workspace',
      now: () => nowMs,
    });
    assert.equal(wsResolved?.conversationId, 'conv-a');
    assert.equal(wsResolved?.source, 'workspace-match');

    // workspace lock on unrelated repo -> null (do not leak conv-b)
    const unknownRepo = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-repo-none-')));
    try {
      const noneResolved = resolveActiveSession({
        dataDir,
        appDataDir,
        repoPath: unknownRepo,
        mode: 'workspace',
        now: () => nowMs,
      });
      assert.equal(noneResolved, null);
    } finally {
      rmSync(unknownRepo, { recursive: true, force: true });
    }

    // explicit pinned conversationId
    const explicitResolved = resolveActiveSession({
      dataDir,
      appDataDir,
      conversationId: 'conv-a',
      repoPath: repoB,
      mode: 'pinned',
      now: () => nowMs,
    });
    assert.equal(explicitResolved?.conversationId, 'conv-a');
    assert.equal(explicitResolved?.source, 'explicit');

    assert.equal(
      resolveActiveSession({
        dataDir,
        appDataDir,
        mode: 'pinned',
        conversationId: null,
        now: () => nowMs,
      }),
      null,
    );
  });

  it('executes scripts/track-session.mjs safely via stdin and outputs {}', () => {
    const out = execFileSync('node', ['scripts/track-session.mjs'], {
      cwd: process.cwd(),
      input: JSON.stringify({
        conversationId: 'conv-hook-cli',
        workspacePaths: [repoA],
        lastUserInput: 'Hello from hook',
        hookEventName: 'SessionStart',
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
      encoding: 'utf-8',
    });
    assert.equal(out.trim(), '{}');

    const reg = loadSessionRegistry({ dataDir });
    assert.equal(reg.latestConversationId, 'conv-hook-cli');
    assert.equal(reg.sessions[0]?.primaryWorkspace, repoA);

    // Malformed stdin still exits 0 and returns {}
    const badOut = execFileSync('node', ['scripts/track-session.mjs'], {
      cwd: process.cwd(),
      input: 'not-valid-json',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
      encoding: 'utf-8',
    });
    assert.equal(badOut.trim(), '{}');
  });

  it('excludes Antigravity conversation paths from detection, recording, and legacy session reads', () => {
    const brainScratch = join(appDataDir, 'brain', 'conv-scratch-1', 'scratch');
    const convSubdir = join(appDataDir, 'conversations', 'conv-dir-1');
    const lookalikeDir = join(appDataDir, 'brain-project');
    mkdirSync(brainScratch, { recursive: true });
    mkdirSync(convSubdir, { recursive: true });
    mkdirSync(lookalikeDir, { recursive: true });

    // Path predicate checks
    assert.equal(isAntigravityConversationPath(brainScratch, { appDataDir }), true);
    assert.equal(isAntigravityConversationPath(`file://${brainScratch}`, { appDataDir }), true);
    assert.equal(isAntigravityConversationPath(convSubdir, { appDataDir }), true);
    assert.equal(isAntigravityConversationPath(lookalikeDir, { appDataDir }), false);
    assert.equal(isAntigravityConversationPath(repoA, { appDataDir }), false);

    // Record a valid workspace session first
    const nowMs = Date.parse('2026-12-21T12:00:00Z');
    recordHookSessionEvent(
      {
        conversationId: 'conv-real',
        workspacePaths: [repoA],
        hookEventName: 'PreInvocation',
      },
      { dataDir, appDataDir, now: () => nowMs - 5000 },
    );

    // Conversations scratch hook event is ignored and does not override latestConversationId
    assert.equal(
      recordHookSessionEvent(
        {
          conversationId: 'conv-scratch-1',
          workspacePaths: [brainScratch],
          hookEventName: 'PreInvocation',
        },
        { dataDir, appDataDir, now: () => nowMs },
      ),
      null,
    );
    // Folderless Stop event for an unrecorded session is ignored
    assert.equal(
      recordHookSessionEvent(
        {
          conversationId: 'conv-unknown-stop',
          hookEventName: 'Stop',
        },
        { dataDir, appDataDir, now: () => nowMs + 1000 },
      ),
      null,
    );

    const regAfter = loadSessionRegistry({ dataDir, appDataDir });
    assert.equal(regAfter.latestConversationId, 'conv-real');
    assert.equal(regAfter.sessions.length, 1);

    // Pre-existing legacy brain/*/scratch session in sessions.json is filtered out automatically
    writeFileSync(
      getSessionsFilePath(dataDir),
      JSON.stringify({
        schemaVersion: 1,
        latestConversationId: 'conv-legacy-scratch',
        updatedAt: new Date(nowMs + 2000).toISOString(),
        sessions: {
          'conv-legacy-scratch': {
            conversationId: 'conv-legacy-scratch',
            workspacePaths: [brainScratch],
            primaryWorkspace: brainScratch,
            updatedAt: new Date(nowMs + 2000).toISOString(),
          },
          'conv-real': {
            conversationId: 'conv-real',
            workspacePaths: [repoA],
            primaryWorkspace: repoA,
            updatedAt: new Date(nowMs - 5000).toISOString(),
          },
        },
      }),
    );

    const regLegacy = loadSessionRegistry({ dataDir, appDataDir });
    assert.equal(regLegacy.sessions.length, 1);
    assert.equal(regLegacy.latestConversationId, 'conv-real');
    assert.equal(regLegacy.sessions[0]?.conversationId, 'conv-real');

    const activeResolved = resolveActiveSession({
      dataDir,
      appDataDir,
      mode: 'auto',
      now: () => nowMs,
    });
    assert.equal(activeResolved?.conversationId, 'conv-real');
    assert.equal(activeResolved?.primaryWorkspace, repoA);
  });

  it('removes workspace entries from sessions.json and updates latestConversationId', () => {
    const nowMs = Date.parse('2026-12-21T12:00:00Z');
    recordHookSessionEvent(
      {
        conversationId: 'conv-a',
        workspacePaths: [repoA],
        hookEventName: 'PreInvocation',
      },
      { dataDir, appDataDir, now: () => nowMs - 2000 },
    );
    recordHookSessionEvent(
      {
        conversationId: 'conv-b',
        workspacePaths: [repoB],
        hookEventName: 'PreInvocation',
      },
      { dataDir, appDataDir, now: () => nowMs - 1000 },
    );

    const removedB = removeWorkspaceFromSessions(repoB, { dataDir, appDataDir });
    assert.equal(removedB.removedSessions, 1);
    const regAfterB = loadSessionRegistry({ dataDir, appDataDir });
    assert.equal(regAfterB.sessions.length, 1);
    assert.equal(regAfterB.latestConversationId, 'conv-a');

    const removedA = removeWorkspaceFromSessions(repoA, { dataDir, appDataDir });
    assert.equal(removedA.removedSessions, 1);
    const regAfterA = loadSessionRegistry({ dataDir, appDataDir });
    assert.equal(regAfterA.sessions.length, 0);
    assert.equal(regAfterA.latestConversationId, null);
  });

  it('skips redundant sessions.json writes on unchanged PreInvocation calls and writes when metadata changes', () => {
    const filePath = getSessionsFilePath(dataDir);
    const baseMs = Date.parse('2026-12-26T10:00:00Z');
    const oldTime = new Date(baseMs - 60_000);

    // Initial PreInvocation (invocationNum: 0) writes sessions.json
    const first = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoA],
        modelName: 'gemini-carbon-high',
        lastUserInput: 'Optimize hooks',
        hookEventName: 'PreInvocation',
        invocationNum: 0,
      },
      { dataDir, appDataDir, now: () => baseMs },
    );
    assert.equal(first.conversationId, 'conv-opt');
    utimesSync(filePath, oldTime, oldTime);
    const mtimeAfterFirst = statSync(filePath).mtimeMs;

    // Follow-up invocations within the same turn skip disk writes
    for (const extra of [{ invocationNum: 1 }, { invocationNum: 2 }, {}]) {
      const skipped = recordHookSessionEvent(
        {
          conversationId: 'conv-opt',
          workspacePaths: [repoA],
          modelName: 'gemini-carbon-high',
          lastUserInput: 'Optimize hooks',
          hookEventName: 'PreInvocation',
          ...extra,
        },
        { dataDir, appDataDir, now: () => baseMs + 5000 },
      );
      assert.equal(skipped.updatedAt, first.updatedAt);
      assert.equal(statSync(filePath).mtimeMs, mtimeAfterFirst);
    }

    // Changing modelName triggers a single rewrite, then subsequent calls skip again
    const modelUpdated = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoA],
        modelName: 'gemini-neon-high',
        lastUserInput: 'Optimize hooks',
        hookEventName: 'PreInvocation',
        invocationNum: 3,
      },
      { dataDir, appDataDir, now: () => baseMs + 10_000 },
    );
    assert.equal(modelUpdated.modelName, 'gemini-neon-high');
    assert.notEqual(modelUpdated.updatedAt, first.updatedAt);

    utimesSync(filePath, oldTime, oldTime);
    const mtimeAfterModel = statSync(filePath).mtimeMs;
    const skippedAfterModel = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoA],
        modelName: 'gemini-neon-high',
        lastUserInput: 'Optimize hooks',
        hookEventName: 'PreInvocation',
        invocationNum: 4,
      },
      { dataDir, appDataDir, now: () => baseMs + 15_000 },
    );
    assert.equal(skippedAfterModel.updatedAt, modelUpdated.updatedAt);
    assert.equal(statSync(filePath).mtimeMs, mtimeAfterModel);

    // Changing lastUserInput or workspacePaths triggers rewrite
    const promptUpdated = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoA],
        modelName: 'gemini-neon-high',
        lastUserInput: 'Second request',
        hookEventName: 'PreInvocation',
        invocationNum: 0,
      },
      { dataDir, appDataDir, now: () => baseMs + 20_000 },
    );
    assert.equal(promptUpdated.lastPromptPreview, 'Second request');

    const wsUpdated = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoB],
        modelName: 'gemini-neon-high',
        lastUserInput: 'Second request',
        hookEventName: 'PreInvocation',
        invocationNum: 1,
      },
      { dataDir, appDataDir, now: () => baseMs + 25_000 },
    );
    assert.equal(wsUpdated.primaryWorkspace, repoB);

    // Another session becoming latest triggers rewrite even with unchanged metadata for conv-opt
    recordHookSessionEvent(
      {
        conversationId: 'conv-other',
        workspacePaths: [repoA],
        hookEventName: 'SessionStart',
      },
      { dataDir, appDataDir, now: () => baseMs + 30_000 },
    );
    const restoredLatest = recordHookSessionEvent(
      {
        conversationId: 'conv-opt',
        workspacePaths: [repoB],
        modelName: 'gemini-neon-high',
        lastUserInput: 'Second request',
        hookEventName: 'PreInvocation',
        invocationNum: 2,
      },
      { dataDir, appDataDir, now: () => baseMs + 35_000 },
    );
    assert.equal(restoredLatest.updatedAt, new Date(baseMs + 35_000).toISOString());
    assert.equal(loadSessionRegistry({ dataDir, appDataDir }).latestConversationId, 'conv-opt');
  });

  it('unifies Stop hook into a single track-session.mjs process that updates sessions and emits turn-end events', () => {
    const hooksConfig = JSON.parse(readFileSync(join(process.cwd(), 'hooks.json'), 'utf-8'));
    const stopHooks = hooksConfig['devflow-session-tracker']?.Stop;
    assert.ok(Array.isArray(stopHooks));
    assert.equal(stopHooks.length, 1);
    assert.ok(String(stopHooks[0]?.command || '').includes('track-session.mjs'));

    recordHookSessionEvent(
      {
        conversationId: 'conv-stop-unified',
        workspacePaths: [repoA],
        lastUserInput: 'Check issue #4',
        hookEventName: 'PreInvocation',
        invocationNum: 0,
      },
      { dataDir, appDataDir },
    );
    recordAgentHookEvent(
      {
        conversationId: 'conv-stop-unified',
        workspacePaths: [repoA],
        hookEventName: 'PostToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gh issue view 4' } },
      },
      { dataDir, appDataDir },
    );

    const out = execFileSync('node', ['scripts/track-session.mjs'], {
      cwd: process.cwd(),
      input: JSON.stringify({
        conversationId: 'conv-stop-unified',
        workspacePaths: [repoA],
        hookEventName: 'Stop',
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
      encoding: 'utf-8',
    });
    assert.equal(out.trim(), '{}');

    const reg = loadSessionRegistry({ dataDir, appDataDir });
    const session = reg.sessions.find((s) => s.conversationId === 'conv-stop-unified');
    assert.equal(session?.lastEvent, 'Stop');
    assert.equal(session?.lastPromptPreview, 'Check issue #4');

    const eventsDir = getAgentEventsDir(dataDir);
    assert.equal(existsSync(eventsDir), true);
    const eventFiles = readdirSync(eventsDir).filter((n) => n.endsWith('.json'));
    assert.equal(eventFiles.length, 1);
    const emitted = JSON.parse(readFileSync(join(eventsDir, eventFiles[0]), 'utf-8'));
    assert.equal(emitted.type, 'turn-end');
    assert.deepEqual(emitted.kinds, ['git', 'issues']);
    assert.equal(emitted.conversationId, 'conv-stop-unified');
  });
});
