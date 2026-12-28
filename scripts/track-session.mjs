#!/usr/bin/env node
import { resolveAppDataDir, resolveDataDir } from '../src/paths.mjs';
import { recordHookSessionEvent } from '../src/session-tracker.mjs';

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
    const raw = await readStdin();
    const trimmed = raw.trim();
    if (trimmed) {
      const payload = JSON.parse(trimmed);
      const dataDir = process.env.PLUGIN_DATA?.trim() || resolveDataDir();
      const appDataDir = resolveAppDataDir();
      try {
        recordHookSessionEvent(payload, { dataDir, appDataDir });
      } catch {
        // Never prevent turn-end event emission on session tracking errors
      }
      const eventName =
        typeof payload?.hookEventName === 'string' && payload.hookEventName.trim()
          ? payload.hookEventName.trim()
          : typeof payload?.hook_event_name === 'string' && payload.hook_event_name.trim()
            ? payload.hook_event_name.trim()
            : '';
      if (eventName === 'Stop') {
        const { recordAgentHookEvent } = await import('../src/agent-events.mjs');
        recordAgentHookEvent(payload, { dataDir, appDataDir });
      }
    }
  } catch {
    // Never block agent lifecycle hooks on tracking errors
  } finally {
    process.stdout.write('{}\n');
  }
}

await main();
