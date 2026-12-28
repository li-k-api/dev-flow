import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isAntigravityConversationPath,
  isPathInsideDir,
  isSafeId,
  resolveAppDataDir,
} from './paths.mjs';

/**
 * Agent events let the sidecar refresh when an agent changes Git or GitHub
 * state from its own tools (`git commit`, `gh issue close`, a GitHub MCP tool...).
 *
 * Hooks run as short-lived processes, so they drop one small JSON file per event
 * into `<dataDir>/agent-events/`; the sidecar watches that folder, consumes
 * (reads and deletes) each file and broadcasts the matching refresh.
 * One file per event means concurrent hooks never race on a shared file.
 */

export const AGENT_EVENTS_DIRNAME = 'agent-events';
const PENDING_DIRNAME = 'pending';
const EVENT_MAX_AGE_MS = 60_000;
const PENDING_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const GH_ISSUE_RE = /^(issue|pr)$/;
const GIT_READONLY_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'show-ref',
  'rev-parse',
  'rev-list',
  'for-each-ref',
  'ls-files',
  'ls-remote',
  'ls-tree',
  'cat-file',
  'blame',
  'grep',
  'shortlog',
  'describe',
  'name-rev',
  'merge-base',
  'check-ignore',
  'check-attr',
  'help',
  'version',
]);
const GIT_WORKING_TREE_ONLY_SUBCOMMANDS = new Set(['restore']);
const GIT_DRY_RUN_WORKING_TREE_SUBCOMMANDS = new Set(['add', 'rm', 'mv', 'clean']);
const GIT_REF_SUBCOMMANDS = new Set([
  'am',
  'cherry-pick',
  'commit',
  'fetch',
  'merge',
  'pull',
  'push',
  'rebase',
  'revert',
  'switch',
]);
const GIT_BRANCH_READ_FLAGS = new Set([
  '--show-current',
  '--list',
  '-l',
  '-a',
  '--all',
  '-r',
  '--remotes',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
]);
const GIT_BRANCH_WRITE_FLAGS = new Set([
  '-d',
  '-D',
  '--delete',
  '-m',
  '-M',
  '--move',
  '-c',
  '-C',
  '--copy',
  '-u',
  '--set-upstream-to',
  '--unset-upstream',
  '--edit-description',
]);
const GIT_TAG_READ_FLAGS = new Set([
  '-l',
  '--list',
  '-v',
  '--verify',
  '--contains',
  '--no-contains',
  '--points-at',
  '--merged',
  '--no-merged',
]);
const GIT_TAG_WRITE_FLAGS = new Set(['-d', '--delete', '-a', '-s', '-u', '-f']);
const GIT_APPLY_READ_FLAGS = new Set(['--check', '--stat', '--numstat', '--summary']);
const GIT_GLOBAL_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const GIT_GLOBAL_OPTS_INLINE_VALUE_RE = /^(--git-dir|--work-tree|--namespace)=/;
const FILE_MUTATION_TOOL_RE =
  /(?:^|[/_.-])(write_files?|edit_file|multi_edit|write_to_file|replace_file_content|multi_replace_file_content|create_file|create_directory|delete_file|move_file|rename_file|apply_patch)$/i;
const FILE_PATH_ARG_KEY_RE =
  /^(path|file_?path|target_?file|file|file_?name|source|dest|destination|from|to|old_?path|new_?path)$/i;
const FILE_LIST_ARG_KEY_RE = /^(paths|files|target_?files)$/i;
const PATCH_TEXT_ARG_KEY_RE = /^(patch|diff|input)$/i;
const PATCH_FILE_LINE_RE = /^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/;
const UNIFIED_DIFF_PLUS_RE = /^\+\+\+ b\/(.+)$/;
const GH_ISSUE_NUMBER_ACTIONS = new Set([
  'close',
  'reopen',
  'edit',
  'comment',
  'delete',
  'lock',
  'unlock',
  'pin',
  'unpin',
  'transfer',
  'develop',
  'merge',
  'ready',
]);
const COMMAND_ARG_KEY_RE = /^(command|commandline|command_line|cmd|script)$/i;
const CWD_ARG_KEY_RE = /^(cwd|workdir|working_?directory|directory)$/i;

export function getAgentEventsDir(dataDir) {
  return join(dataDir, AGENT_EVENTS_DIRNAME);
}

function pickString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function asObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Not JSON
    }
  }
  return null;
}

/** Pull the tool name and args out of a PostToolUse payload, whatever its exact nesting. */
export function extractToolCall(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const call =
    asObject(payload.toolCall) ??
    asObject(payload.tool_call) ??
    asObject(payload.postToolHookArgs?.toolCall) ??
    asObject(payload.post_tool_hook_args?.tool_call) ??
    null;
  const name = pickString(call?.name, call?.toolName, payload.toolName, payload.tool_name);
  if (!name) return null;
  const args =
    asObject(call?.args) ??
    asObject(call?.arguments) ??
    asObject(call?.input) ??
    asObject(payload.toolInput) ??
    asObject(payload.tool_input) ??
    {};
  if (name.toLowerCase() === 'call_mcp_tool') {
    const innerToolName = pickString(args.ToolName, args.toolName, args.tool_name);
    if (innerToolName) {
      const serverName = pickString(args.ServerName, args.serverName, args.server_name);
      const unwrappedName = serverName ? `${serverName}/${innerToolName}` : innerToolName;
      const unwrappedArgs = asObject(args.Arguments ?? args.arguments) ?? {};
      return { name: unwrappedName, args: unwrappedArgs };
    }
  }
  return { name, args };
}

function collectCommandStrings(args) {
  const out = [];
  for (const [key, value] of Object.entries(args)) {
    if (COMMAND_ARG_KEY_RE.test(key)) {
      if (typeof value === 'string') out.push(value);
      else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
        out.push(value.join(' '));
      }
    }
  }
  return out;
}

/** Very small shell-ish tokenizer: enough to read `git`/`gh` invocations. */
export function splitShellSegments(command) {
  const segments = [];
  let tokens = [];
  let current = '';
  let hasToken = false;
  let quote = null;
  const pushToken = () => {
    if (hasToken) tokens.push(current);
    current = '';
    hasToken = false;
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        i += 1;
        current += command[i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      i += 1;
      if (command[i] !== '\n') {
        current += command[i];
        hasToken = true;
      }
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
      pushSegment();
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      pushToken();
      continue;
    }
    current += ch;
    hasToken = true;
  }
  pushSegment();
  return segments;
}

function stripLeadingEnv(tokens) {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  while (
    i < tokens.length &&
    (tokens[i] === 'command' || tokens[i] === 'exec' || tokens[i] === 'env')
  ) {
    i += 1;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  }
  return tokens.slice(i);
}

function programName(token) {
  const parts = String(token).split('/');
  return parts[parts.length - 1];
}

function resolveAgainst(base, target) {
  if (!target) return base;
  if (isAbsolute(target)) return target;
  if (target === '~' || target.startsWith('~/')) return target; // Left as-is; not resolved here.
  return base ? resolve(base, target) : target;
}

function classifyGit(tokens, cwd) {
  let i = 1;
  let gitCwd = cwd;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const opt = tokens[i];
    if (GIT_GLOBAL_OPTS_WITH_VALUE.has(opt)) {
      if (opt === '-C' && tokens[i + 1]) gitCwd = resolveAgainst(gitCwd, tokens[i + 1]);
      i += 2;
      continue;
    }
    if (GIT_GLOBAL_OPTS_INLINE_VALUE_RE.test(opt)) {
      i += 1;
      continue;
    }
    i += 1;
  }
  const sub = tokens[i];
  if (!sub) return null;
  const subArgs = tokens.slice(i + 1);

  if (GIT_READONLY_SUBCOMMANDS.has(sub)) {
    return { kind: 'readonly', cwd: gitCwd };
  }

  if (sub === 'branch') {
    const hasReadFlag = subArgs.some((arg) => GIT_BRANCH_READ_FLAGS.has(arg));
    const hasWriteFlag = subArgs.some((arg) => GIT_BRANCH_WRITE_FLAGS.has(arg));
    const hasPositional = subArgs.some((arg) => !arg.startsWith('-'));
    if (hasReadFlag || (!hasWriteFlag && !hasPositional)) {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (sub === 'tag') {
    const hasWriteFlag = subArgs.some((arg) => GIT_TAG_WRITE_FLAGS.has(arg));
    const hasReadFlag = subArgs.some((arg) => GIT_TAG_READ_FLAGS.has(arg));
    if (subArgs.length === 0 || (hasReadFlag && !hasWriteFlag)) {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (sub === 'stash') {
    if (subArgs[0] === 'list' || subArgs[0] === 'show') {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (sub === 'remote') {
    if (
      subArgs.length === 0 ||
      subArgs.every(
        (arg) => arg === '-v' || arg === '--verbose' || arg === 'show' || arg === 'get-url',
      )
    ) {
      return { kind: 'readonly', cwd: gitCwd };
    }
    const firstPositional = subArgs.find((arg) => !arg.startsWith('-'));
    if (firstPositional === 'show' || firstPositional === 'get-url') {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (sub === 'worktree') {
    if (subArgs[0] === 'list') {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (GIT_DRY_RUN_WORKING_TREE_SUBCOMMANDS.has(sub)) {
    if (subArgs.some((arg) => arg === '-n' || arg === '--dry-run')) {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: false, workingTreeChanged: true };
  }

  if (GIT_WORKING_TREE_ONLY_SUBCOMMANDS.has(sub)) {
    return { kind: 'git', cwd: gitCwd, refsChanged: false, workingTreeChanged: true };
  }

  if (sub === 'apply') {
    const hasReadFlag = subArgs.some((arg) => GIT_APPLY_READ_FLAGS.has(arg));
    const hasApplyFlag = subArgs.includes('--apply');
    if (hasReadFlag && !hasApplyFlag) {
      return { kind: 'readonly', cwd: gitCwd };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: false, workingTreeChanged: true };
  }

  if (sub === 'checkout') {
    const createsBranch = subArgs.some((arg) => arg === '-b' || arg === '-B' || arg === '--orphan');
    if (subArgs.includes('--') && !createsBranch) {
      return { kind: 'git', cwd: gitCwd, refsChanged: false, workingTreeChanged: true };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (sub === 'reset') {
    const dashDashIdx = subArgs.indexOf('--');
    const beforeDashDash = dashDashIdx >= 0 ? subArgs.slice(0, dashDashIdx) : subArgs;
    const positionals = beforeDashDash.filter((arg) => !arg.startsWith('-'));
    if (positionals.length === 0 || positionals[0] === 'HEAD') {
      return { kind: 'git', cwd: gitCwd, refsChanged: false, workingTreeChanged: true };
    }
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  if (GIT_REF_SUBCOMMANDS.has(sub)) {
    return { kind: 'git', cwd: gitCwd, refsChanged: true, workingTreeChanged: true };
  }

  return { kind: 'unknown', cwd: gitCwd };
}

function classifyGh(tokens, cwd) {
  let repoSlug = null;
  const rest = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === '-R' || tok === '--repo') {
      repoSlug = tokens[i + 1] ?? null;
      i += 1;
      continue;
    }
    if (tok.startsWith('--repo=')) {
      repoSlug = tok.slice('--repo='.length);
      continue;
    }
    rest.push(tok);
  }
  if (repoSlug) {
    // gh accepts HOST/OWNER/REPO and URLs; the sidecar keys issues by OWNER/REPO.
    const cleaned = repoSlug.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '');
    const parts = cleaned.split('/').filter(Boolean);
    repoSlug = parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : null;
  }
  const group = rest[0];
  if (group === 'api') {
    const path = rest.find((t) => !t.startsWith('-') && t !== 'api') ?? '';
    if (/\/(issues|pulls)\b/.test(path) || /graphql/.test(path)) {
      return { kinds: ['issues'], cwd, repoSlug, issueNumber: null };
    }
    return null;
  }
  if (!group || !GH_ISSUE_RE.test(group)) return null;
  const action = rest[1] ?? '';
  if (
    action === 'list' ||
    action === 'view' ||
    action === 'status' ||
    action === 'diff' ||
    action === 'checks'
  ) {
    return null;
  }
  let issueNumber = null;
  if (GH_ISSUE_NUMBER_ACTIONS.has(action)) {
    const target = rest.slice(2).find((t) => !t.startsWith('-'));
    const match = target ? /(?:^#?|\/(?:issues|pull)\/)(\d+)$/.exec(target) : null;
    if (match) issueNumber = Number(match[1]);
  }
  const kinds = ['issues'];
  // Merging or checking out a PR moves local or remote refs too.
  if (group === 'pr' && (action === 'merge' || action === 'checkout')) kinds.push('git');
  return { kinds, cwd, repoSlug, issueNumber: group === 'issue' ? issueNumber : null };
}

/** Classify one shell command line. Returns the refreshes it calls for, or null. */
export function classifyCommand(command, cwd = null) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const kinds = new Set();
  let resultCwd = cwd;
  let repoSlug = null;
  let issueNumber = null;
  let issueNumberConflict = false;
  let refsChanged = false;
  let workingTreeChanged = false;
  let sawGitOrGh = false;
  let mentioned = false;
  let segCwd = cwd;
  for (const raw of splitShellSegments(command)) {
    const tokens = stripLeadingEnv(raw);
    if (tokens.length === 0) continue;
    const prog = programName(tokens[0]);
    if (prog === 'cd' && tokens[1]) {
      segCwd = resolveAgainst(segCwd, tokens[1]);
      continue;
    }
    if (prog === 'git') {
      sawGitOrGh = true;
      const hit = classifyGit(tokens, segCwd);
      if (hit?.kind === 'git') {
        kinds.add('git');
        resultCwd = hit.cwd;
        if (hit.refsChanged) {
          refsChanged = true;
          mentioned = true;
        }
        if (hit.workingTreeChanged) {
          workingTreeChanged = true;
        }
      } else if (hit?.kind === 'unknown') {
        mentioned = true;
      }
    } else if (prog === 'gh') {
      sawGitOrGh = true;
      mentioned = true;
      const hit = classifyGh(tokens, segCwd);
      if (hit) {
        for (const k of hit.kinds) kinds.add(k);
        if (hit.kinds.includes('git')) {
          refsChanged = true;
          workingTreeChanged = true;
        }
        resultCwd = hit.cwd;
        if (hit.repoSlug) repoSlug = hit.repoSlug;
        if (hit.issueNumber) {
          if (issueNumber && issueNumber !== hit.issueNumber) issueNumberConflict = true;
          issueNumber = hit.issueNumber;
        }
      }
    } else if (/api\.github\.com/.test(tokens.join(' '))) {
      sawGitOrGh = true;
      mentioned = true;
      kinds.add('issues');
    }
  }
  if (kinds.size === 0) {
    return sawGitOrGh
      ? { kinds: [], cwd: resultCwd, repoSlug: null, issueNumber: null, mentioned }
      : null;
  }
  const result = {
    kinds: [...kinds].sort(),
    cwd: resultCwd,
    repoSlug,
    issueNumber: issueNumberConflict ? null : issueNumber,
    mentioned,
  };
  if (kinds.has('git')) {
    result.refsChanged = refsChanged;
    result.workingTreeChanged = workingTreeChanged;
  }
  return result;
}

/** Classify a GitHub-ish MCP tool by its name (e.g. `github/issue_write`, `create_pull_request`). */
export function classifyMcpToolName(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower) return null;
  // Read-only tools never change anything.
  if (/(^|[/_.:-])(get|list|search|read|view|fetch)([_-]|$)/.test(lower)) return null;
  if (/[_-](get|list|search|read|view|fetch)$/.test(lower)) return null;
  if (/issue|pull_?request|sub_issue|label|milestone/.test(lower)) {
    const kinds = ['issues'];
    if (/merge/.test(lower)) {
      kinds.push('git');
      return { kinds, refsChanged: true, workingTreeChanged: true, mentioned: true };
    }
    return { kinds, mentioned: true };
  }
  if (/github/.test(lower)) return { kinds: [], mentioned: true };
  return null;
}

function collectFileToolPaths(args) {
  const out = [];
  for (const [key, value] of Object.entries(args)) {
    if (FILE_PATH_ARG_KEY_RE.test(key)) {
      if (typeof value === 'string' && value.trim()) out.push(value.trim());
    } else if (FILE_LIST_ARG_KEY_RE.test(key) && Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) {
          out.push(item.trim());
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          for (const [subKey, subVal] of Object.entries(item)) {
            if (FILE_PATH_ARG_KEY_RE.test(subKey) && typeof subVal === 'string' && subVal.trim()) {
              out.push(subVal.trim());
            }
          }
        }
      }
    } else if (PATCH_TEXT_ARG_KEY_RE.test(key) && typeof value === 'string' && value.trim()) {
      for (const rawLine of value.split(/\r?\n/)) {
        const patchMatch = PATCH_FILE_LINE_RE.exec(rawLine);
        if (patchMatch?.[1]?.trim()) {
          out.push(patchMatch[1].trim());
          continue;
        }
        const unifiedMatch = UNIFIED_DIFF_PLUS_RE.exec(rawLine);
        if (unifiedMatch?.[1]?.trim() && unifiedMatch[1].trim() !== '/dev/null') {
          out.push(unifiedMatch[1].trim());
        }
      }
    }
  }
  return out;
}

function normalizeToolFilePath(rawPath, baseCwd) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  let raw = rawPath.trim();
  if (raw.startsWith('file://')) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      return null;
    }
  }
  return resolveAgainst(baseCwd, raw);
}

function isIgnoredAgentFilePath(targetPath, payload, { appDataDir }) {
  if (!targetPath || targetPath === '~' || targetPath.startsWith('~/')) return false;
  if (isAntigravityConversationPath(targetPath, { appDataDir })) return true;
  const artifactDir = pickString(payload?.artifactDirectoryPath, payload?.artifact_directory_path);
  if (artifactDir && isPathInsideDir(targetPath, artifactDir)) return true;
  const transcriptPath = pickString(payload?.transcriptPath, payload?.transcript_path);
  if (transcriptPath && isPathInsideDir(targetPath, transcriptPath)) return true;
  return false;
}

function payloadWorkspacePaths(payload) {
  const out = [];
  const list = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
  }
  if (out.length === 0 && typeof payload?.cwd === 'string' && payload.cwd.trim()) {
    out.push(payload.cwd.trim());
  }
  return out;
}

/**
 * Classify a PostToolUse payload.
 * `kinds` lists the refreshes to send now; `mentioned` says the tool touched Git/GitHub
 * at all, so the turn should get one more refresh when it stops.
 */
export function classifyToolUse(payload, { appDataDir = resolveAppDataDir() } = {}) {
  const call = extractToolCall(payload);
  if (!call) return null;
  const workspacePaths = payloadWorkspacePaths(payload);
  let baseCwd = null;
  for (const [key, value] of Object.entries(call.args)) {
    if (CWD_ARG_KEY_RE.test(key) && typeof value === 'string' && value.trim()) {
      baseCwd = value.trim();
      break;
    }
  }
  baseCwd = baseCwd ?? pickString(payload.cwd) ?? workspacePaths[0] ?? null;

  const commands = collectCommandStrings(call.args);
  let result = null;
  if (commands.length > 0) {
    const kinds = new Set();
    let cwd = baseCwd;
    let repoSlug = null;
    let issueNumber = null;
    let refsChanged = false;
    let workingTreeChanged = false;
    let mentioned = false;
    for (const command of commands) {
      const hit = classifyCommand(command, baseCwd);
      if (!hit) continue;
      mentioned = mentioned || hit.mentioned;
      for (const k of hit.kinds) kinds.add(k);
      if (hit.kinds.includes('git')) {
        refsChanged = refsChanged || Boolean(hit.refsChanged);
        workingTreeChanged = workingTreeChanged || hit.workingTreeChanged !== false;
      }
      if (hit.kinds.length > 0) cwd = hit.cwd ?? cwd;
      repoSlug = hit.repoSlug ?? repoSlug;
      issueNumber = hit.issueNumber ?? issueNumber;
    }
    if (kinds.size > 0 || mentioned) {
      result = { kinds: [...kinds].sort(), cwd, repoSlug, issueNumber, mentioned };
      if (kinds.has('git')) {
        result.refsChanged = refsChanged;
        result.workingTreeChanged = workingTreeChanged;
      }
    }
  } else if (FILE_MUTATION_TOOL_RE.test(call.name)) {
    const rawPaths = collectFileToolPaths(call.args);
    if (rawPaths.length > 0) {
      const seen = new Set();
      const keptPaths = [];
      for (const raw of rawPaths) {
        const norm = normalizeToolFilePath(raw, baseCwd);
        if (!norm || isIgnoredAgentFilePath(norm, payload, { appDataDir })) continue;
        if (!seen.has(norm)) {
          seen.add(norm);
          keptPaths.push(norm);
        }
      }
      if (keptPaths.length === 0) return null;
      const isDirTool = /(?:^|[/_.-])create_directory$/i.test(call.name);
      const primaryCwd = isDirTool
        ? keptPaths[0]
        : keptPaths[0].startsWith('~')
          ? baseCwd
          : dirname(keptPaths[0]);
      result = {
        kinds: ['git'],
        refsChanged: false,
        workingTreeChanged: true,
        cwd: primaryCwd,
        targetPaths: keptPaths,
        repoSlug: null,
        issueNumber: null,
        mentioned: false,
      };
    } else {
      if (!baseCwd || isIgnoredAgentFilePath(baseCwd, payload, { appDataDir })) return null;
      result = {
        kinds: ['git'],
        refsChanged: false,
        workingTreeChanged: true,
        cwd: baseCwd,
        repoSlug: null,
        issueNumber: null,
        mentioned: false,
      };
    }
  } else {
    const hit = classifyMcpToolName(call.name);
    if (hit) {
      const owner = pickString(call.args.owner);
      const repo = pickString(call.args.repo, call.args.repository);
      let repoSlug = null;
      if (owner && repo) repoSlug = `${owner}/${repo}`;
      else if (repo?.includes('/')) repoSlug = repo;
      const num = Number(call.args.issue_number ?? call.args.issueNumber ?? call.args.number);
      result = {
        kinds: hit.kinds,
        cwd: baseCwd,
        repoSlug,
        issueNumber:
          Number.isInteger(num) && num > 0 && !/pull/.test(call.name.toLowerCase()) ? num : null,
        mentioned: true,
      };
      if (hit.kinds.includes('git')) {
        result.refsChanged = Boolean(hit.refsChanged);
        result.workingTreeChanged = hit.workingTreeChanged !== false;
      }
    }
  }
  if (!result) return null;
  return {
    ...result,
    toolName: call.name,
    workspacePaths,
    conversationId: pickString(payload.conversationId),
  };
}

function writeEventFile(dir, event) {
  mkdirSync(dir, { recursive: true });
  const id = `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const tmp = join(dir, `.${id}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(event)}\n`, 'utf-8');
  renameSync(tmp, join(dir, `${id}.json`));
}

function pruneOld(dir, maxAgeMs, nowMs) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) rmSync(full, { force: true });
    } catch {
      // Ignore races with the sidecar consuming files
    }
  }
}

function pendingMarkerPath(dataDir, conversationId) {
  return join(getAgentEventsDir(dataDir), PENDING_DIRNAME, `${conversationId}.json`);
}

/**
 * Handle one hook payload (PostToolUse or Stop) and write whatever event it calls for.
 * Returns the event written, or null.
 */
export function recordAgentHookEvent(
  payload,
  { dataDir, appDataDir = resolveAppDataDir(), now = Date.now } = {},
) {
  if (!payload || typeof payload !== 'object' || !dataDir) return null;
  const eventName = pickString(payload.hookEventName, payload.hook_event_name) ?? '';
  const dir = getAgentEventsDir(dataDir);
  const nowMs = now();
  const convId = pickString(payload.conversationId);
  const safeConvId = convId && isSafeId(convId) ? convId : null;

  if (eventName === 'Stop') {
    if (!safeConvId) return null;
    const markerPath = pendingMarkerPath(dataDir, safeConvId);
    if (!existsSync(markerPath)) return null;
    let marker = null;
    try {
      marker = JSON.parse(readFileSync(markerPath, 'utf-8'));
    } catch {
      marker = null;
    }
    rmSync(markerPath, { force: true });
    const event = {
      type: 'turn-end',
      kinds: ['git', 'issues'],
      refsChanged: Boolean(marker?.refsChanged),
      workingTreeChanged: true,
      cwd: marker?.cwd ?? null,
      repoSlug: marker?.repoSlug ?? null,
      issueNumber: null,
      workspacePaths: payloadWorkspacePaths(payload),
      conversationId: safeConvId,
      at: nowMs,
    };
    writeEventFile(dir, event);
    pruneOld(dir, EVENT_MAX_AGE_MS, nowMs);
    return event;
  }

  if (typeof payload.error === 'string' && payload.error.trim()) return null;

  const hit = classifyToolUse(payload, { appDataDir });
  if (!hit) return null;

  if (hit.mentioned && safeConvId) {
    try {
      const markerPath = pendingMarkerPath(dataDir, safeConvId);
      let prev = null;
      if (existsSync(markerPath)) {
        try {
          prev = JSON.parse(readFileSync(markerPath, 'utf-8'));
        } catch {
          prev = null;
        }
      }
      mkdirSync(join(dir, PENDING_DIRNAME), { recursive: true });
      writeFileSync(
        markerPath,
        `${JSON.stringify({
          cwd: hit.cwd ?? prev?.cwd ?? null,
          repoSlug: hit.repoSlug ?? prev?.repoSlug ?? null,
          refsChanged: Boolean(prev?.refsChanged || hit.refsChanged),
          at: nowMs,
        })}\n`,
        'utf-8',
      );
      pruneOld(join(dir, PENDING_DIRNAME), PENDING_MAX_AGE_MS, nowMs);
    } catch {
      // The turn-end refresh is only a safety net
    }
  }

  if (hit.kinds.length === 0) return null;
  const event = {
    type: 'tool-use',
    kinds: hit.kinds,
    cwd: hit.cwd,
    repoSlug: hit.repoSlug,
    issueNumber: hit.issueNumber,
    toolName: hit.toolName,
    workspacePaths: hit.workspacePaths,
    conversationId: safeConvId,
    at: nowMs,
  };
  if (hit.kinds.includes('git')) {
    event.refsChanged = Boolean(hit.refsChanged);
    event.workingTreeChanged = hit.workingTreeChanged !== false;
  }
  if (Array.isArray(hit.targetPaths) && hit.targetPaths.length > 0) {
    event.targetPaths = hit.targetPaths;
  }
  writeEventFile(dir, event);
  pruneOld(dir, EVENT_MAX_AGE_MS, nowMs);
  return event;
}

/**
 * Sidecar side: watch the events folder and hand each fresh event to `onEvent`.
 * Files are deleted as they are read; stale ones (from before the sidecar started) are dropped.
 */
export function createAgentEventWatcher({
  dataDir,
  onEvent,
  debounceMs = 50,
  maxAgeMs = EVENT_MAX_AGE_MS,
  now = Date.now,
} = {}) {
  const dir = getAgentEventsDir(dataDir);
  let watcher = null;
  let timer = null;
  let closed = false;
  let draining = false;
  let drainAgain = false;

  function drain() {
    if (closed) return;
    if (draining) {
      drainAgain = true;
      return;
    }
    draining = true;
    try {
      let names = [];
      try {
        names = readdirSync(dir);
      } catch {
        names = [];
      }
      const events = [];
      for (const name of names.sort()) {
        if (!name.endsWith('.json') || name.startsWith('.')) continue;
        const full = join(dir, name);
        let raw = null;
        try {
          raw = readFileSync(full, 'utf-8');
        } catch {
          continue;
        }
        rmSync(full, { force: true });
        let event = null;
        try {
          event = JSON.parse(raw);
        } catch {
          continue;
        }
        if (!event || typeof event !== 'object') continue;
        if (typeof event.at === 'number' && now() - event.at > maxAgeMs) continue;
        events.push(event);
      }
      for (const event of events) {
        try {
          const ret = onEvent?.(event);
          if (ret && typeof ret.catch === 'function') ret.catch(() => {});
        } catch {
          // A failing handler must not stop the watcher
        }
      }
    } finally {
      draining = false;
      if (drainAgain) {
        drainAgain = false;
        schedule();
      }
    }
  }

  function schedule() {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      drain();
    }, debounceMs);
    timer.unref?.();
  }

  function start() {
    if (closed || watcher) return;
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return;
    }
    // Drop whatever piled up while no sidecar was running.
    pruneOld(dir, maxAgeMs, now());
    try {
      watcher = watch(dir, { persistent: false }, (_type, filename) => {
        const name = typeof filename === 'string' ? filename : null;
        if (name && (!name.endsWith('.json') || name.startsWith('.'))) return;
        schedule();
      });
      watcher.on('error', () => {});
    } catch {
      watcher = null;
    }
    schedule();
  }

  function close() {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      watcher?.close();
    } catch {
      // Ignore
    }
    watcher = null;
  }

  return { start, close, drain };
}
