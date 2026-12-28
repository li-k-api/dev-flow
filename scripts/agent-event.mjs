#!/usr/bin/env node
// PostToolUse / Stop hook: when the agent changes Git or GitHub state from its own tools,
// leave a small event file for the Dev Flow sidecar so the panel refreshes on its own.
import { recordAgentHookEvent } from '../src/agent-events.mjs';
import { resolveAppDataDir, resolveDataDir } from '../src/paths.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
    });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  try {
    const raw = (await readStdin()).trim();
    if (raw) {
      const payload = JSON.parse(raw);
      const dataDir = process.env.PLUGIN_DATA?.trim() || resolveDataDir();
      recordAgentHookEvent(payload, { dataDir, appDataDir: resolveAppDataDir() });
    }
  } catch {
    // Never block or slow down the agent on refresh bookkeeping
  } finally {
    process.stdout.write('{}\n');
  }
}

await main();
