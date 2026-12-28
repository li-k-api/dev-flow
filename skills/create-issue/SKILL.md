---
name: create-issue
description: >-
  Create a new GitHub issue following the repository's user-focused issue
  writing rules (title prefix, concise intent/outcome body, no implementation
  details). Use when the user asks to register, file, or create a new GitHub
  issue (e.g. "신규 이슈 등록해줘", "이슈 하나 만들어줘", "create a GitHub issue").
---

# Create Issue Workflow

Register a concise, user- and product-focused GitHub issue via `gh`, verify no duplicate open issue exists, and confirm creation.

## Steps

### 1. Inspect Repository & Existing Issues

1. Verify the current workspace is connected to a GitHub repository:
   - Run `gh repo view --json nameWithOwner,url`. If `gh` is unauthenticated or no GitHub remote exists, stop and inform the user.
2. Check existing open issues and available labels to avoid duplicates and match repository conventions:
   - Run `gh issue list --state open --limit 30 --json number,title,labels`
   - Run `gh label list --limit 30 --json name,description`
3. If an open issue already covers the exact same request, inform the user with its number and title and ask whether to update it or still create a new issue.

### 2. Clarify Intent & Scope (Only If Needed)

- If the user's request is clear enough to determine the issue type (`기능`, `개선`, or `버그`), motivation, and expected outcome, proceed directly without asking unnecessary questions.
- If the core intent or expected user-facing behavior is ambiguous, ask a concise clarifying question before creating the issue.
- Optionally inspect relevant workspace context only to understand product constraints or edge cases for `## 주의사항`—never expose internal code details in the issue body.

### 3. Draft Title & Body (Follow `rules/AGENTS.md`)

Format the issue strictly around user/product intent and observable behavior (~10 lines total):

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

### 4. Create & Verify the Issue

1. Select matching repository labels if clearly applicable (e.g., `enhancement`, `bug`); omit `--label` if no clear match exists.
2. Create the issue using `gh issue create`:
   - Pass `--title` and `--body-file -` (heredoc) so multiline markdown and quotes are preserved cleanly.
3. Verify creation by inspecting the returned URL or running `gh issue view <number> --json number,title,url,state`.
4. Report the created issue number, title, and URL to the user. Note that Dev Flow automatically refreshes its issue list after `gh issue create` completes.
