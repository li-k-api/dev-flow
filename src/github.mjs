import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ISSUE_LIST_JSON_FIELDS = [
  'number',
  'title',
  'state',
  'labels',
  'updatedAt',
  'url',
].join(',');

export const ISSUE_DETAIL_JSON_FIELDS = [
  'number',
  'title',
  'state',
  'stateReason',
  'labels',
  'assignees',
  'author',
  'createdAt',
  'updatedAt',
  'closedAt',
  'url',
  'body',
  'comments',
].join(',');

export function createGitHubClient(runner = execFileAsync) {
  async function runGh(cwd, args) {
    try {
      const { stdout } = await runner('gh', args, {
        cwd,
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return stdout.trim();
    } catch (err) {
      const stderr = err?.stderr ? String(err.stderr).trim() : '';
      const msg = stderr || err?.message || 'gh command failed';
      throw new Error(msg);
    }
  }

  function withRepoFlag(args, repoSlug) {
    return repoSlug ? [...args, '-R', repoSlug] : args;
  }

  async function listIssues(
    repoPath,
    { state = 'open', search = '', limit = 30, repoSlug = null } = {},
  ) {
    const args = [
      'issue',
      'list',
      '--state',
      state,
      '--limit',
      String(limit),
      '--json',
      ISSUE_LIST_JSON_FIELDS,
    ];
    if (search?.trim()) {
      args.push('--search', search.trim());
    }
    const out = await runGh(repoPath, withRepoFlag(args, repoSlug));
    return out ? JSON.parse(out) : [];
  }

  async function getIssue(repoPath, number, { repoSlug = null } = {}) {
    const args = withRepoFlag(
      ['issue', 'view', String(number), '--json', ISSUE_DETAIL_JSON_FIELDS],
      repoSlug,
    );
    const out = await runGh(repoPath, args);
    return out ? JSON.parse(out) : null;
  }

  async function createIssue(repoPath, { title, body = '', labels = [], repoSlug = null }) {
    if (!title?.trim()) throw new Error('Issue title is required');
    const args = ['issue', 'create', '--title', title.trim(), '--body', body];
    for (const label of labels || []) {
      const clean = String(label).trim();
      if (clean) args.push('--label', clean);
    }
    const url = await runGh(repoPath, withRepoFlag(args, repoSlug));
    const numMatch = url.match(/\/issues\/(\d+)\s*$/);
    if (numMatch) {
      return getIssue(repoPath, Number(numMatch[1]), { repoSlug });
    }
    return { url };
  }

  async function editIssue(
    repoPath,
    number,
    { title, body, addLabels = [], removeLabels = [], repoSlug = null },
  ) {
    const args = ['issue', 'edit', String(number)];
    if (title?.trim()) args.push('--title', title.trim());
    if (body !== undefined) args.push('--body', body);
    for (const label of addLabels || []) {
      const clean = String(label).trim();
      if (clean) args.push('--add-label', clean);
    }
    for (const label of removeLabels || []) {
      const clean = String(label).trim();
      if (clean) args.push('--remove-label', clean);
    }
    await runGh(repoPath, withRepoFlag(args, repoSlug));
    return getIssue(repoPath, Number(number), { repoSlug });
  }

  async function closeIssue(
    repoPath,
    number,
    { reason = 'completed', comment = '', repoSlug = null } = {},
  ) {
    const validReason = reason === 'not planned' || reason === 'duplicate' ? reason : 'completed';
    const args = ['issue', 'close', String(number), '--reason', validReason];
    if (comment?.trim()) args.push('--comment', comment.trim());
    await runGh(repoPath, withRepoFlag(args, repoSlug));
    return getIssue(repoPath, Number(number), { repoSlug });
  }

  async function reopenIssue(repoPath, number, { comment = '', repoSlug = null } = {}) {
    const args = ['issue', 'reopen', String(number)];
    if (comment?.trim()) args.push('--comment', comment.trim());
    await runGh(repoPath, withRepoFlag(args, repoSlug));
    return getIssue(repoPath, Number(number), { repoSlug });
  }

  async function commentIssue(repoPath, number, body, { repoSlug = null } = {}) {
    if (!body?.trim()) throw new Error('Comment body is required');
    const args = withRepoFlag(
      ['issue', 'comment', String(number), '--body', body.trim()],
      repoSlug,
    );
    const out = await runGh(repoPath, args);
    return { url: out || null };
  }

  async function listLabels(repoPath, { repoSlug = null } = {}) {
    const args = withRepoFlag(
      ['label', 'list', '--limit', '100', '--json', 'name,color,description'],
      repoSlug,
    );
    const out = await runGh(repoPath, args);
    return out ? JSON.parse(out) : [];
  }

  return {
    listIssues,
    getIssue,
    createIssue,
    editIssue,
    closeIssue,
    reopenIssue,
    commentIssue,
    listLabels,
  };
}

export const githubClient = createGitHubClient();
