---
name: create-issue-from-drive
description: >-
  Create GitHub issues from documents stored in Google Drive under
  `kapi-hub/<project-name>/` while keeping Drive read-only and following the
  repository's user-focused issue writing rules. Use when the user asks to
  register GitHub issues from Google Drive notes, ideas, or action items
  (e.g. "드라이브 아이디어 폴더에서 이슈 등록해줘", "kapi-hub 문서로 이슈 만들어줘").
---

# Create Issue from Drive Workflow

Read documents from `kapi-hub/<project-name>/` in Google Drive via `gdrive` (read-only), verify no duplicate open issue exists, and register concise user- and product-focused GitHub issues via `gh`.

## Steps

### 1. Inspect Repository & Existing Issues

1. Verify the current workspace is connected to a GitHub repository:
   - Run `gh repo view --json nameWithOwner,url`. If `gh` is unauthenticated or no GitHub remote exists, stop and inform the user.
2. Check existing open issues and available labels to avoid duplicates and match repository conventions:
   - Run `gh issue list --state open --limit 30 --json number,title,labels`
   - Run `gh label list --limit 30 --json name,description`

### 2. Locate the Project Folder in Google Drive

1. Derive `<project-name>` from the current workspace root directory name (`basename`).
2. Using the `gdrive` CLI (read-only commands only):
   - Find the `kapi-hub` folder: `gdrive readonly search --name-exact "kapi-hub"`
   - Find `<project-name>` under `kapi-hub`: `gdrive readonly search --parent-id <kapi-hub-id> --name-exact "<project-name>"`
   - If no folder matches `<project-name>`, list the folders inside `kapi-hub` (`gdrive readonly ls <kapi-hub-id> --max 50`) and ask the user which project folder to use.

### 3. Find & Read Target Documents (Read-Only)

1. Inspect `<project-name>` using `gdrive readonly tree <project-folder-id>` (or `gdrive readonly ls` on the subfolder the user named, such as `아이디어`, `조치사항`, or `홍보`).
2. Filter out documents whose name already starts with `[완료]_` unless the user explicitly asks to include them.
3. Determine which document(s) to turn into issues:
   - If the user already specified a subfolder or document(s) in their prompt, target those matching non-completed documents.
   - If multiple documents exist and the target is ambiguous, list the candidate documents and ask the user which one(s) to register.
4. Read each target document into a temporary file (e.g., `/tmp/`):
   - Check item metadata/type via `gdrive readonly ls <folder-id>` or `gdrive readonly info <file-id>`.
   - Record each target document's exact Google Drive `<file-id>` and `<file-name>` from that metadata so Step 5 can link it locally after the issue is created.
   - If the item is a Google Doc (`document` / `application/vnd.google-apps.document`), even when its filename ends in `.md`, run:
     `gdrive readonly export <file-id> /tmp/<safe-name>.md --format md`
   - Otherwise (plain uploaded `.md` or text file), run:
     `gdrive readonly download <file-id> --out /tmp/<safe-name>.md`
5. **Keep Drive strictly read-only**: Do **not** rename, move, or modify any Drive file here (never run `gdrive mutate ...`). Adding `[완료]_` belongs to the `finish-issue` workflow.

### 4. Check Duplicates & Draft Issues (`rules/AGENTS.md`)

1. Compare each document's goal against the open issues from Step 1.
   - If an open issue already covers the exact same request, inform the user with its number and title and ask whether to update it or still create a new issue.
   - If the user chooses to update an existing open issue from the Drive document, still record its `<owner/repo>#<number>` mapping in Step 5.
2. Draft the issue strictly around user/product intent and observable behavior (~10 lines total), translating any technical notes inside the Drive document into product-level outcomes:
   - **Title**: `[기능|개선|버그] 한 줄 요약`
   - **Body**:

```markdown
## 왜 하나요?

- (배경과 목적 1~2문장)

## 끝나면 뭐가 달라지나요?

- [ ] (완료 후 체감·동작 변화 2~4개)

## 주의사항

- (호환성·예외·제약 등. 해당 없으면 이 섹션 생략)
```

   - **Strict exclusions**: Never include file paths (`src/...`), function/component/symbol names, package/library names, or code implementation details anywhere in the title or body.
   - **No Drive tracking metadata in issues**: Never put Google Drive `fileId`, Drive URLs, or hidden tracking comments inside the issue title or body. Drive mappings are stored solely in `$PLUGIN_DATA/issue_drive_links.json`.

### 5. Create, Link & Verify Issue(s)

1. Select matching repository labels if clearly applicable (e.g., `enhancement`, `bug`); omit `--label` if no clear match exists.
2. Create each issue using `gh issue create`:
   - Pass `--title` and `--body-file -` (heredoc) so multiline markdown and quotes are preserved cleanly.
3. Verify creation by inspecting the returned URL or running `gh issue view <number> --json number,title,url,state`.
4. Record the `<owner/repo>#<number>` ↔ Drive `{ fileId, fileName }` mapping in `$PLUGIN_DATA/issue_drive_links.json` using the plugin helper script [issue-drive-links.mjs](../../scripts/issue-drive-links.mjs) (resolve `<plugin-root>` as two directories above this `SKILL.md`—never assume `./scripts/` exists in the user's target repository):
   ```bash
   node "<plugin-root>/scripts/issue-drive-links.mjs" set \
     --repo "<owner/repo>" \
     --issue "<number>" \
     --file-id "<drive-file-id>" \
     --file-name "<drive-file-name>"
   ```
   - You may pass `--issue-url "<created-issue-url>"` instead of `--repo` and `--issue`.
   - Confirm the JSON output contains `"ok": true` and `"key": "<owner/repo>#<number>"`.
5. Report each created issue number, title, and URL to the user (noting that the source Drive file was kept strictly read-only and linked locally for automatic `[완료]_` renaming during `finish-issue`). Note that Dev Flow automatically refreshes its issue list after `gh issue create` completes.
