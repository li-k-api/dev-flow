#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSidecarServer } from '../sidecars/workspace-hub/server.mjs';

const require = createRequire(import.meta.url);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const viteConfigPath = join(repoRoot, 'sidecars', 'workspace-hub', 'vite.config.ts');

function resolveViteBinPath() {
  const vitePkgPath = require.resolve('vite/package.json');
  const vitePkg = require(vitePkgPath);
  const viteBinRel = typeof vitePkg.bin === 'string' ? vitePkg.bin : vitePkg.bin.vite;
  return join(dirname(vitePkgPath), viteBinRel);
}

function parseDevPort(rawValue) {
  const trimmed = rawValue?.trim();
  if (!trimmed) return 8765;
  const parsed = Number(trimmed);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  return 8765;
}

async function main() {
  const requestedPort = parseDevPort(process.env.DEVFLOW_PORT);
  const sidecar = createSidecarServer({ port: requestedPort });
  const { port } = await sidecar.start();
  console.error(`[dev-flow] sidecar listening on http://127.0.0.1:${port}`);

  const rawArgs = process.argv.slice(2);
  const viteArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const viteBinPath = resolveViteBinPath();

  const viteChild = spawn(
    process.execPath,
    [viteBinPath, '--config', viteConfigPath, ...viteArgs],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, DEVFLOW_PORT: String(port) },
    },
  );

  let shutdownPromise = null;
  const shutdown = (exitCode = 0, signal = 'SIGTERM') => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      if (viteChild.exitCode === null && viteChild.signalCode === null && !viteChild.killed) {
        const waitForExit = new Promise((resolveExit) => {
          const forceTimer = setTimeout(() => {
            try {
              viteChild.kill('SIGKILL');
            } catch {
              // Ignore
            }
          }, 3000);
          forceTimer.unref?.();
          viteChild.once('exit', () => {
            clearTimeout(forceTimer);
            resolveExit();
          });
          try {
            viteChild.kill(signal);
          } catch {
            clearTimeout(forceTimer);
            resolveExit();
          }
        });
        await waitForExit;
      }
      await sidecar.stop().catch(() => {});
      process.exit(exitCode);
    })();
    return shutdownPromise;
  };

  process.once('SIGINT', () => void shutdown(0, 'SIGINT'));
  process.once('SIGTERM', () => void shutdown(0, 'SIGTERM'));
  process.once('SIGHUP', () => void shutdown(0, 'SIGHUP'));

  viteChild.once('error', (err) => {
    console.error('[dev-flow] failed to start Vite dev server:', err);
    void shutdown(1, 'SIGTERM');
  });

  viteChild.once('exit', (code, signal) => {
    if (shutdownPromise) return;
    const exitCode = typeof code === 'number' ? code : signal ? 1 : 0;
    void shutdown(exitCode, 'SIGTERM');
  });
}

main().catch((err) => {
  console.error('[dev-flow] dev runner failed:', err);
  process.exit(1);
});
