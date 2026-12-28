import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, watch } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GIT_ROOT_WATCH_FILES = new Set([
  'HEAD',
  'index',
  'packed-refs',
  'MERGE_HEAD',
  'REBASE_HEAD',
  'CHERRY_PICK_HEAD',
  'ORIG_HEAD',
]);

function hashText(value) {
  return createHash('sha256')
    .update(String(value ?? ''))
    .digest('hex');
}

async function defaultExecGit(cwd, args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: 5000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

/**
 * Watch `.git` metadata directories for repository state changes
 * (commits, branch switches, merges, tags, working tree status)
 * and emit debounced callbacks when fingerprints actually change.
 */
export function createGitWatcherManager({
  execGit = defaultExecGit,
  debounceMs = 300,
  onChange,
} = {}) {
  const entries = new Map();
  let closedAll = false;

  async function runGitSafe(cwd, args) {
    try {
      return await execGit(cwd, args);
    } catch {
      return '';
    }
  }

  async function resolveGitDirs(repoPath) {
    const [rawGitDir, rawCommonDir] = await Promise.all([
      runGitSafe(repoPath, ['rev-parse', '--git-dir']),
      runGitSafe(repoPath, ['rev-parse', '--git-common-dir']),
    ]);
    const gitDirRel = rawGitDir.trim();
    if (!gitDirRel) return null;
    const gitDir = isAbsolute(gitDirRel) ? gitDirRel : resolve(repoPath, gitDirRel);
    const commonRel = rawCommonDir.trim();
    const gitCommonDir = commonRel
      ? isAbsolute(commonRel)
        ? commonRel
        : resolve(repoPath, commonRel)
      : gitDir;
    return { gitDir, gitCommonDir };
  }

  async function computeSnapshot(repoPath, gitDir, gitCommonDir) {
    let headRaw = '';
    try {
      const headFile = join(gitDir, 'HEAD');
      if (existsSync(headFile)) {
        headRaw = readFileSync(headFile, 'utf-8').trim();
      }
    } catch {
      // Fall back to git commands below
    }

    let stashLogRaw = '';
    try {
      const stashLogFile = join(gitCommonDir || gitDir, 'logs', 'refs', 'stash');
      if (existsSync(stashLogFile)) {
        stashLogRaw = readFileSync(stashLogFile, 'utf-8');
      }
    } catch {
      // Ignore stash log read errors
    }

    const [headSha, branch, showRef, statusPorcelain] = await Promise.all([
      runGitSafe(repoPath, ['rev-parse', 'HEAD']),
      runGitSafe(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runGitSafe(repoPath, ['show-ref']),
      runGitSafe(repoPath, ['--no-optional-locks', 'status', '--porcelain=v1']),
    ]);

    return {
      refsFingerprint: hashText(
        `${headRaw}\n${headSha.trim()}\n${branch.trim()}\n${showRef}\n${stashLogRaw}`,
      ),
      workingTreeFingerprint: hashText(statusPorcelain),
    };
  }

  function closeWatchers(entry) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    for (const watcher of entry.watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore close errors
      }
    }
    entry.watchers = [];
  }

  function scheduleCheck(repoPath) {
    const entry = entries.get(repoPath);
    if (!entry || entry.disposed || closedAll) return;

    if (entry.checking) {
      entry.pendingAfterCheck = true;
      return;
    }

    if (entry.timer) {
      clearTimeout(entry.timer);
    }

    entry.timer = setTimeout(async () => {
      entry.timer = null;
      if (entry.disposed || closedAll || !entries.has(repoPath)) return;

      entry.checking = true;
      try {
        const next = await computeSnapshot(repoPath, entry.gitDir, entry.gitCommonDir);
        if (entry.disposed || closedAll || !entries.has(repoPath)) return;

        const prev = entry.snapshot;
        entry.snapshot = next;
        if (prev) {
          const refsChanged = next.refsFingerprint !== prev.refsFingerprint;
          const workingTreeChanged = next.workingTreeFingerprint !== prev.workingTreeFingerprint;
          if ((refsChanged || workingTreeChanged) && typeof onChange === 'function') {
            await onChange({ repoPath, refsChanged, workingTreeChanged });
          }
        }
      } catch {
        // Ignore transient git command errors during rapid operations
      } finally {
        entry.checking = false;
        if (entry.pendingAfterCheck && !entry.disposed && !closedAll) {
          entry.pendingAfterCheck = false;
          scheduleCheck(repoPath);
        } else {
          entry.pendingAfterCheck = false;
        }
      }
    }, debounceMs);
    entry.timer.unref?.();
  }

  function attachWatchers(entry) {
    const { repoPath, gitDir, gitCommonDir } = entry;
    if (existsSync(gitDir)) {
      try {
        const rootWatcher = watch(gitDir, { persistent: false }, (_eventType, filename) => {
          const name = typeof filename === 'string' ? filename : null;
          if (name) {
            if (name.endsWith('.lock')) return;
            if (!GIT_ROOT_WATCH_FILES.has(name)) return;
          }
          scheduleCheck(repoPath);
        });
        rootWatcher.on('error', () => {});
        entry.watchers.push(rootWatcher);
      } catch {
        // Ignore watch errors
      }
    }

    const refsLogDir = join(gitCommonDir, 'logs', 'refs');
    if (existsSync(refsLogDir)) {
      try {
        const stashWatcher = watch(refsLogDir, { persistent: false }, (_eventType, filename) => {
          const name = typeof filename === 'string' ? filename : null;
          if (name && name !== 'stash') return;
          scheduleCheck(repoPath);
        });
        stashWatcher.on('error', () => {});
        entry.watchers.push(stashWatcher);
      } catch {
        // Ignore watch errors
      }
    }

    const refsDir = join(gitCommonDir, 'refs');
    if (existsSync(refsDir)) {
      const supportsRecursive = process.platform === 'darwin' || process.platform === 'win32';
      if (supportsRecursive) {
        try {
          const refsWatcher = watch(
            refsDir,
            { recursive: true, persistent: false },
            (_eventType, filename) => {
              const name = typeof filename === 'string' ? filename : null;
              if (name?.endsWith('.lock')) return;
              scheduleCheck(repoPath);
            },
          );
          refsWatcher.on('error', () => {});
          entry.watchers.push(refsWatcher);
        } catch {
          // Ignore watch errors
        }
      } else {
        const refSubDirs = [
          refsDir,
          join(refsDir, 'heads'),
          join(refsDir, 'tags'),
          join(refsDir, 'remotes'),
        ];
        for (const subDir of refSubDirs) {
          if (!existsSync(subDir)) continue;
          try {
            const subWatcher = watch(subDir, { persistent: false }, (_eventType, filename) => {
              const name = typeof filename === 'string' ? filename : null;
              if (name?.endsWith('.lock')) return;
              scheduleCheck(repoPath);
            });
            subWatcher.on('error', () => {});
            entry.watchers.push(subWatcher);
          } catch {
            // Ignore watch errors
          }
        }
      }
    }
  }

  async function acquire(repoPath) {
    if (closedAll || !repoPath) return;
    const existing = entries.get(repoPath);
    if (existing) {
      existing.refCount += 1;
      return;
    }

    const entry = {
      repoPath,
      refCount: 1,
      disposed: false,
      gitDir: '',
      gitCommonDir: '',
      snapshot: null,
      watchers: [],
      timer: null,
      checking: false,
      pendingAfterCheck: false,
    };
    entries.set(repoPath, entry);

    const dirs = await resolveGitDirs(repoPath);
    if (!dirs || entry.disposed || closedAll || entries.get(repoPath) !== entry) {
      if (entries.get(repoPath) === entry) {
        entries.delete(repoPath);
      }
      return;
    }

    entry.gitDir = dirs.gitDir;
    entry.gitCommonDir = dirs.gitCommonDir;
    entry.snapshot = await computeSnapshot(repoPath, dirs.gitDir, dirs.gitCommonDir);
    if (entry.disposed || closedAll || entries.get(repoPath) !== entry) {
      if (entries.get(repoPath) === entry) {
        entries.delete(repoPath);
      }
      return;
    }

    attachWatchers(entry);
  }

  function release(repoPath) {
    const entry = entries.get(repoPath);
    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      entry.disposed = true;
      closeWatchers(entry);
      entries.delete(repoPath);
    }
  }

  function closeAll() {
    closedAll = true;
    for (const entry of entries.values()) {
      entry.disposed = true;
      closeWatchers(entry);
    }
    entries.clear();
  }

  return {
    acquire,
    release,
    closeAll,
    getWatchedRepoCount: () => entries.size,
  };
}
