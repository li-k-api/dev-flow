import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonSafe } from './json-file.mjs';
import {
  buildCheckFailurePrompt,
  CHECK_CATEGORIES,
  CHECK_CATEGORY_LABELS,
  extractFailureExcerpt,
  formatDurationMs,
  stripAnsi,
  summarizeCheckRun,
} from './workspace-checks-format.mjs';

export {
  buildCheckFailurePrompt,
  CHECK_CATEGORIES,
  CHECK_CATEGORY_LABELS,
  extractFailureExcerpt,
  formatDurationMs,
  stripAnsi,
  summarizeCheckRun,
};

export const DEFAULT_CHECK_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_HEAD_OUTPUT_BYTES = 8 * 1024;

const NODE_SCRIPT_WHITELIST = Object.freeze({
  test: ['test', 'test:unit', 'test:ci', 'test:mcp', 'test:e2e'],
  typecheck: ['typecheck', 'type-check', 'check-types', 'tsc'],
  lint: ['check', 'lint', 'lint:check', 'format:check'],
  build: ['build', 'build:mcp-app', 'compile'],
});

const WATCH_OR_DEV_RE =
  /(?:\bnodemon\b|\bvite\s+dev\b|\bnext\s+dev\b|\bnuxt\s+dev\b|\bastro\s+dev\b|\btsc\b.*(?:\s-w\b|\s--watch\b))/i;
const WATCH_FLAG_RE = /(?:^|\s)--watch(?![=a-z-])/i;
const WATCH_OPT_OUT_RE = /(?:--watch=false|--watchAll=false|\bvitest\s+run\b|\s--run\b)/i;
const BARE_VITE_RE = /^(?:vite|next|nuxt|astro)(?:\s+--[a-z-]+(?:[= ][^\s]+)?)*$/i;

/**
 * Detect the package manager for a Node.js workspace from lockfiles or `packageManager`.
 */
export function detectNodePackageManager(workspaceDir, pkgJson = null) {
  if (existsSync(join(workspaceDir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(workspaceDir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(workspaceDir, 'bun.lock')) || existsSync(join(workspaceDir, 'bun.lockb'))) {
    return 'bun';
  }
  const pmField = typeof pkgJson?.packageManager === 'string' ? pkgJson.packageManager.trim() : '';
  if (pmField.startsWith('pnpm@')) return 'pnpm';
  if (pmField.startsWith('yarn@')) return 'yarn';
  if (pmField.startsWith('bun@')) return 'bun';
  return 'npm';
}

/**
 * Return true if a package.json script appears to start a watch loop or dev server.
 */
export function isWatchOrDevScript(scriptBody) {
  if (typeof scriptBody !== 'string') return false;
  const trimmed = scriptBody.trim();
  if (!trimmed) return true;
  if (WATCH_OR_DEV_RE.test(trimmed)) return true;
  if (BARE_VITE_RE.test(trimmed)) return true;
  if (WATCH_FLAG_RE.test(trimmed) && !WATCH_OPT_OUT_RE.test(trimmed)) return true;
  return false;
}

/**
 * Strip server-internal execution fields (`cmd`, `args`) before returning checks to clients.
 */
export function toPublicCheckItem(item) {
  return {
    id: item.id,
    category: item.category,
    label: item.label,
    source: item.source,
    commandPreview: item.commandPreview,
    primary: Boolean(item.primary),
  };
}

/**
 * Discover strictly whitelisted, safe quality check commands for a workspace directory.
 * Arbitrary shell strings are never accepted or constructed.
 */
export function discoverWorkspaceChecks(workspaceDir) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim() || !existsSync(workspaceDir)) {
    return [];
  }

  const checks = [];
  const seenPrimaryCategory = new Set();
  const pushCheck = (entry) => {
    const isPrimary = !seenPrimaryCategory.has(entry.category);
    if (isPrimary) seenPrimaryCategory.add(entry.category);
    checks.push({ ...entry, primary: isPrimary });
  };

  // 1. Node.js package.json whitelist
  const pkgPath = join(workspaceDir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = readJsonSafe(pkgPath, null);
    const scripts =
      pkg && typeof pkg === 'object' && pkg.scripts && typeof pkg.scripts === 'object'
        ? pkg.scripts
        : null;
    if (scripts) {
      const pm = detectNodePackageManager(workspaceDir, pkg);
      for (const category of CHECK_CATEGORIES) {
        const allowedNames = NODE_SCRIPT_WHITELIST[category] || [];
        for (const name of allowedNames) {
          if (!Object.hasOwn(scripts, name)) continue;
          const body = scripts[name];
          if (typeof body !== 'string' || isWatchOrDevScript(body)) continue;
          pushCheck({
            id: `${pm}:${name}`,
            category,
            label: name,
            source: 'package.json',
            cmd: pm,
            args: ['run', name],
            commandPreview: `${pm} run ${name}`,
          });
        }
      }
    }
  }

  // 2. Rust (Cargo.toml) fixed safe commands
  if (existsSync(join(workspaceDir, 'Cargo.toml'))) {
    pushCheck({
      id: 'cargo:test',
      category: 'test',
      label: 'cargo test',
      source: 'Cargo.toml',
      cmd: 'cargo',
      args: ['test'],
      commandPreview: 'cargo test',
    });
    pushCheck({
      id: 'cargo:check',
      category: 'typecheck',
      label: 'cargo check',
      source: 'Cargo.toml',
      cmd: 'cargo',
      args: ['check'],
      commandPreview: 'cargo check',
    });
    pushCheck({
      id: 'cargo:clippy',
      category: 'lint',
      label: 'cargo clippy',
      source: 'Cargo.toml',
      cmd: 'cargo',
      args: ['clippy', '--all-targets'],
      commandPreview: 'cargo clippy --all-targets',
    });
    pushCheck({
      id: 'cargo:build',
      category: 'build',
      label: 'cargo build',
      source: 'Cargo.toml',
      cmd: 'cargo',
      args: ['build'],
      commandPreview: 'cargo build',
    });
  }

  // 3. Go (go.mod) fixed safe commands
  if (existsSync(join(workspaceDir, 'go.mod'))) {
    pushCheck({
      id: 'go:test',
      category: 'test',
      label: 'go test',
      source: 'go.mod',
      cmd: 'go',
      args: ['test', './...'],
      commandPreview: 'go test ./...',
    });
    pushCheck({
      id: 'go:vet',
      category: 'lint',
      label: 'go vet',
      source: 'go.mod',
      cmd: 'go',
      args: ['vet', './...'],
      commandPreview: 'go vet ./...',
    });
    pushCheck({
      id: 'go:build',
      category: 'build',
      label: 'go build',
      source: 'go.mod',
      cmd: 'go',
      args: ['build', './...'],
      commandPreview: 'go build ./...',
    });
  }

  // 4. Python (pyproject.toml) fixed safe commands when explicitly declared
  const pyprojectPath = join(workspaceDir, 'pyproject.toml');
  if (existsSync(pyprojectPath)) {
    try {
      const rawPy = readFileSync(pyprojectPath, 'utf-8');
      if (/\bpytest\b/i.test(rawPy)) {
        pushCheck({
          id: 'py:pytest',
          category: 'test',
          label: 'pytest',
          source: 'pyproject.toml',
          cmd: 'pytest',
          args: [],
          commandPreview: 'pytest',
        });
      }
      if (/\bmypy\b/i.test(rawPy)) {
        pushCheck({
          id: 'py:mypy',
          category: 'typecheck',
          label: 'mypy',
          source: 'pyproject.toml',
          cmd: 'mypy',
          args: ['.'],
          commandPreview: 'mypy .',
        });
      }
      if (/\bruff\b/i.test(rawPy)) {
        pushCheck({
          id: 'py:ruff',
          category: 'lint',
          label: 'ruff check',
          source: 'pyproject.toml',
          cmd: 'ruff',
          args: ['check', '.'],
          commandPreview: 'ruff check .',
        });
      }
    } catch {
      // Ignore unreadable pyproject.toml
    }
  }

  return checks;
}

/**
 * Bounded UTF-8 output buffer that keeps the leading `headBytes` and the rolling
 * trailing `maxBytes - headBytes` once output exceeds `maxBytes`.
 */
export function createBoundedOutputBuffer(
  maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
  headBytes = DEFAULT_HEAD_OUTPUT_BYTES,
) {
  const safeMax = Math.max(256, Math.trunc(maxBytes));
  const safeHead = Math.min(Math.max(64, Math.trunc(headBytes)), Math.floor(safeMax / 2));
  const safeTail = Math.max(128, safeMax - safeHead);

  let totalBytes = 0;
  let truncated = false;
  let headBuf = Buffer.alloc(0);
  let tailBuf = Buffer.alloc(0);

  const append = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf-8');
    if (buf.length === 0) return;
    totalBytes += buf.length;

    if (!truncated) {
      if (headBuf.length + buf.length <= safeMax) {
        headBuf = Buffer.concat([headBuf, buf]);
        return;
      }
      const combined = Buffer.concat([headBuf, buf]);
      headBuf = combined.subarray(0, safeHead);
      tailBuf = combined.subarray(Math.max(safeHead, combined.length - safeTail));
      truncated = true;
      return;
    }

    const nextTail = Buffer.concat([tailBuf, buf]);
    tailBuf = nextTail.length > safeTail ? nextTail.subarray(nextTail.length - safeTail) : nextTail;
  };

  const snapshot = () => {
    if (!truncated) {
      return {
        text: headBuf.toString('utf-8'),
        truncated: false,
        totalBytes,
      };
    }
    const omitted = Math.max(0, totalBytes - headBuf.length - tailBuf.length);
    const headStr = headBuf.toString('utf-8').replace(/\uFFFD$/, '');
    const tailStr = tailBuf.toString('utf-8').replace(/^\uFFFD+/, '');
    return {
      text: `${headStr}\n\n... (중간 출력 ${omitted.toLocaleString('en-US')} bytes 생략) ...\n\n${tailStr}`,
      truncated: true,
      totalBytes,
    };
  };

  return { append, snapshot };
}
