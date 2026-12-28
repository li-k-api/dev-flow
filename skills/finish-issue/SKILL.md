---
name: finish-issue
description: >-
  Complete a finished GitHub issue task by committing changes to a separate
  feature/fix branch, merging into `dev`, updating the issue body to reflect
  completed outcomes, closing the issue with a summary comment, and marking any
  linked `kapi-hub` Google Drive document with `[완료]_`. Use when the user asks
  to wrap up or finish an issue, commit and merge to `dev`, or close out
  completed work (e.g. "이슈 마무리해줘", "브랜치에 커밋하고 dev에 머지하고 이슈 닫아줘").
---

# Finish Issue Workflow

Commit completed work to a dedicated branch, merge it into `dev`, update the GitHub issue body, close the issue, and mark any linked Google Drive document under `kapi-hub` as complete. Assume development and verification are already complete unless the user asks otherwise.

## Steps

### 1. Inspect Current State & Issue

1. Run `git status` and `git branch --show-current` to verify there are changes to commit (or unmerged commits on a working branch).
   - If the working tree is clean and the current branch has no unmerged commits ahead of `dev`, stop and inform the user.
2. Identify the target GitHub issue number from the conversation context, branch name, or `gh issue list --state open`.
   - If ambiguous, ask the user which issue number to close before proceeding.
3. Read the current issue details with `gh issue view <number>`.

### 2. Commit on a Separate Branch

1. If currently on `dev` or `main` (or `master`):
   - Create and switch to a new branch named `<type>/#<number>-<short-slug>` (e.g. `feat/#12-add-export`, `fix/#15-login-error`, `chore/#18-cleanup`), matching the issue type and concise English kebab-case summary.
2. If already on a dedicated working branch (not `dev`/`main`/`master`), stay on it.
3. Stage relevant changes (`git add`)—never stage untracked secrets/env files—and commit using Conventional Commits with a **Korean** subject summary (following `rules/AGENTS.md`):
   - Format: `<type>: <한국어 한 줄 요약> (#<number>)` (omit `(#<number>)` only when no issue number applies)
   - Keep `<type>` in English (`feat`, `fix`, `chore`, `refactor`, `docs`, `test`, etc.).
   - Always write the commit subject summary in natural Korean—never in English (e.g. `feat: 월말 분석 데이터 내려받기 알림 추가 (#117)`).
   - If there are already committed changes on the working branch and no unstaged changes, skip creating an empty commit.

### 3. Merge into `dev`

1. Verify `dev` exists (`git rev-parse --verify dev`). If `dev` does not exist, stop and ask the user which target branch to merge into.
2. Switch to `dev` (`git checkout dev`) and merge the working branch (`git merge --no-ff <working-branch>` or standard fast-forward if preferred by repo history; default to `git merge <working-branch>`).
   - If a merge conflict occurs, do **not** force-resolve silently; stop and report the conflicting files to the user.
3. Clean up the merged local working branch (`git branch -d <working-branch>`).
   - Do **not** push to remote (`git push`) unless the user explicitly requested it.

### 4. Update & Close the GitHub Issue

1. Update the issue body (`gh issue edit <number> --body ...`) following the workspace issue-writing rules:
   - Check off completed items (`- [x]`) under `## 끝나면 뭐가 달라지나요?` and adjust wording if the final user-facing behavior changed during implementation.
   - Keep the body concise (~10 lines) and focused only on intent and user/product-facing changes.
   - **Never** include file paths, symbol/function names, package names, implementation details, or Google Drive file IDs/tracking metadata in the issue body.
2. Close the issue with a brief technical completion comment (`gh issue close <number> --comment "..."`):
   - Include the commit hash, merged branch (`dev`), and a concise summary of what was implemented.

### 5. Mark Linked Google Drive Document Complete (If Applicable)

Run this step only after the branch merge and GitHub issue closure have succeeded.

1. **Look up the saved mapping in `$PLUGIN_DATA/issue_drive_links.json` first** using the plugin helper script [issue-drive-links.mjs](../../scripts/issue-drive-links.mjs) (resolve `<plugin-root>` as two directories above this `SKILL.md`—never assume `./scripts/` exists in the target workspace):
   ```bash
   node "<plugin-root>/scripts/issue-drive-links.mjs" get \
     --repo "<owner/repo>" \
     --issue "<number>"
   ```
   - You may omit `--repo` to auto-detect `<owner/repo>` from the workspace's `origin` remote, or pass `--issue-url "<issue-url>"`.
   - **If `"found": true`**: Proceed directly with `link.fileId` automatically—even in a brand-new conversation session—without asking the user.
   - **If `"found": false`**: Check the current conversation context for a linked Google Drive document under `kapi-hub/<project-name>/` (e.g., referenced earlier in this session via `create-issue-from-drive`). If none is in context, do **not** scan or guess across Google Drive automatically; ask the user directly whether there is a linked document under `kapi-hub/<project-name>/` to mark with `[완료]_` (and skip this step if none).
2. **Inspect live Drive metadata and rename idempotently**:
   - Run `gdrive readonly info <file-id>` to confirm the file exists and read its current filename on Drive (falling back to `link.fileName` only if needed; if deleted or inaccessible, inform the user clearly).
   - If the current filename does **not** already start with `[완료]_`, rename it in place via `gdrive mutate rename <file-id> "[완료]_<current-name>"`.
   - Do **not** move the file to another folder or modify its contents (keep it as a snapshot).
   - If the filename already starts with `[완료]_`, leave it unchanged.
3. **Update the saved mapping status** (when a mapping exists in `$PLUGIN_DATA/issue_drive_links.json`):
   ```bash
   node "<plugin-root>/scripts/issue-drive-links.mjs" complete \
     --repo "<owner/repo>" \
     --issue "<number>" \
     --file-name "[완료]_<original-name>"
   ```

## Verification

- Confirm `git status` is clean on `dev` and the latest commit is present (`git log -1 --oneline`).
- Confirm `gh issue view <number> --json state` shows `CLOSED`.
- If a Drive document was renamed, confirm the updated name with `gdrive readonly info <file-id>`.
- Note that Dev Flow automatically refreshes its Issue and Graph tabs after `git` and `gh` commands complete.
