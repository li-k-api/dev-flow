#!/usr/bin/env node
import {
  formatCompletedDriveFileName,
  getIssueDriveLink,
  listIssueDriveLinks,
  markIssueDriveLinkCompleted,
  parseIssueDriveRef,
  removeIssueDriveLink,
  resolveRepoSlugFromCwd,
  setIssueDriveLink,
} from '../src/issue-drive-links.mjs';
import { getIssueDriveLinksPath, resolveDataDir } from '../src/paths.mjs';

const COMMAND_ALIASES = new Map([
  ['set', 'set'],
  ['link', 'set'],
  ['record', 'set'],
  ['save', 'set'],
  ['get', 'get'],
  ['lookup', 'get'],
  ['find', 'get'],
  ['complete', 'complete'],
  ['mark-complete', 'complete'],
  ['done', 'complete'],
  ['remove', 'remove'],
  ['delete', 'remove'],
  ['unlink', 'remove'],
  ['list', 'list'],
  ['ls', 'list'],
  ['help', 'help'],
  ['--help', 'help'],
  ['-h', 'help'],
]);

const VALUE_FLAGS = new Map([
  ['--repo', 'repo'],
  ['--issue', 'issue'],
  ['--number', 'issue'],
  ['--key', 'key'],
  ['--issue-url', 'issueUrl'],
  ['--url', 'issueUrl'],
  ['--file-id', 'fileId'],
  ['--file-name', 'fileName'],
  ['--data-dir', 'dataDir'],
  ['--cwd', 'cwd'],
]);

function writeJson(stream, payload) {
  stream.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function getUsage() {
  return {
    usage: 'node scripts/issue-drive-links.mjs <set|get|complete|remove|list> [options]',
    options: [
      '--repo <owner/repo|remote-url>',
      '--issue <number|#number|issue-url>',
      '--key <owner/repo#number>',
      '--issue-url <https://github.com/owner/repo/issues/number>',
      '--file-id <drive-file-id>',
      '--file-name <drive-file-name>',
      '--data-dir <path>',
      '--cwd <path>',
      '--require',
    ],
  };
}

function parseCliArgs(argv) {
  if (argv.length === 0) {
    return { command: 'help', opts: {} };
  }

  const rawCommand = argv[0];
  const command = COMMAND_ALIASES.get(rawCommand);
  if (!command) {
    throw new Error(`Unknown command: ${rawCommand}`);
  }

  const opts = { require: false };
  const positionals = [];

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { command: 'help', opts };
    }
    if (arg === '--require') {
      opts.require = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      const flag = arg.slice(0, eqIdx);
      const value = arg.slice(eqIdx + 1);
      const key = VALUE_FLAGS.get(flag);
      if (!key) {
        throw new Error(`Unknown option: ${flag}`);
      }
      opts[key] = value;
      continue;
    }

    const key = VALUE_FLAGS.get(arg);
    if (key) {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for option: ${arg}`);
      }
      opts[key] = argv[i + 1];
      i += 1;
      continue;
    }

    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }

  if (positionals.length > 0 && !opts.key) {
    const firstPos = positionals[0];
    if (firstPos.includes('#') || firstPos.includes('/issues/')) {
      opts.key = firstPos;
    } else if (!opts.issue) {
      opts.issue = firstPos;
    }
  }

  return { command, opts };
}

function buildRefFromOpts(opts) {
  const cwd = typeof opts.cwd === 'string' && opts.cwd.trim() ? opts.cwd.trim() : process.cwd();
  const hasEmbeddedRepo =
    (typeof opts.key === 'string' && (opts.key.includes('#') || opts.key.includes('/issues/'))) ||
    (typeof opts.issueUrl === 'string' && opts.issueUrl.includes('/issues/')) ||
    (typeof opts.issue === 'string' &&
      (opts.issue.includes('/issues/') || /^[^#\s]+\/[^#\s]+#\d+$/.test(opts.issue.trim())));

  const explicitRepo = typeof opts.repo === 'string' && opts.repo.trim() ? opts.repo.trim() : null;
  const repo = explicitRepo ?? (hasEmbeddedRepo ? undefined : resolveRepoSlugFromCwd(cwd));

  return parseIssueDriveRef({
    key: opts.key,
    issueUrl: opts.issueUrl,
    repo,
    issueNumber: opts.issue,
  });
}

function resolveEffectiveDataDir(opts) {
  const raw = typeof opts.dataDir === 'string' ? opts.dataDir.trim() : '';
  return resolveDataDir(raw || undefined);
}

function main() {
  const { command, opts } = parseCliArgs(process.argv.slice(2));
  if (command === 'help') {
    writeJson(process.stdout, { ok: true, ...getUsage() });
    return;
  }

  const dataDir = resolveEffectiveDataDir(opts);
  const storePath = getIssueDriveLinksPath(dataDir);

  if (command === 'set') {
    const ref = buildRefFromOpts(opts);
    const link = setIssueDriveLink(
      { ...ref, fileId: opts.fileId, fileName: opts.fileName },
      { dataDir },
    );
    writeJson(process.stdout, { ok: true, storePath, link });
    return;
  }

  if (command === 'get') {
    const ref = buildRefFromOpts(opts);
    const link = getIssueDriveLink(ref, { dataDir });
    if (!link) {
      writeJson(process.stdout, {
        ok: true,
        found: false,
        key: ref.key,
        storePath,
        link: null,
      });
      if (opts.require) {
        process.exitCode = 1;
      }
      return;
    }
    writeJson(process.stdout, {
      ok: true,
      found: true,
      key: link.key,
      storePath,
      link,
      targetCompletedName: formatCompletedDriveFileName(link.fileName),
    });
    return;
  }

  if (command === 'complete') {
    const ref = buildRefFromOpts(opts);
    const link = markIssueDriveLinkCompleted(ref, { fileName: opts.fileName, dataDir });
    if (!link) {
      writeJson(process.stdout, {
        ok: true,
        found: false,
        key: ref.key,
        storePath,
        link: null,
      });
      return;
    }
    writeJson(process.stdout, {
      ok: true,
      found: true,
      key: link.key,
      storePath,
      link,
    });
    return;
  }

  if (command === 'remove') {
    const ref = buildRefFromOpts(opts);
    const result = removeIssueDriveLink(ref, { dataDir });
    writeJson(process.stdout, { ok: true, ...result, storePath });
    return;
  }

  if (command === 'list') {
    const links = listIssueDriveLinks({ repo: opts.repo ?? null, dataDir });
    writeJson(process.stdout, { ok: true, storePath, links });
    return;
  }
}

try {
  main();
} catch (err) {
  writeJson(process.stderr, { ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
}
