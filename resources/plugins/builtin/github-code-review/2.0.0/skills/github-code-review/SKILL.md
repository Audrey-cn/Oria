---
name: github-code-review
description: '用于 PR 评审、代码审查和质量检查。分析差异、通过 gh 或 REST 发表行内评论、多维度并行评审和置信度过滤。'
version: 2.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [GitHub, Code-Review, Pull-Requests, Git, Quality, Parallel-Review, Multi-Agent]
    related_skills: [github-auth, github-pr-workflow, simplify-code]
---

# GitHub Code Review

Perform code reviews on local changes before pushing, or review open PRs on GitHub. Most of this skill uses plain `git` — the `gh`/`curl` split only matters for PR-level interactions.

**Enhanced with:** Multi-agent parallel review pattern from `pr-review-toolkit` — 6 specialized review dimensions running concurrently, each focusing on a single quality concern. Confidence-based filtering ensures only high-signal findings surface.

## Prerequisites

- Authenticated with GitHub (see `github-auth` skill)
- Inside a git repository

### Setup (for PR interactions)

```bash
if command -v gh &>/dev/null && gh auth status &>/dev/null; then
  AUTH="gh"
else
  AUTH="git"
  if [ -z "$GITHUB_TOKEN" ]; then
    if _hermes_env="${HERMES_HOME:-$HOME/.hermes}/.env"; [ -f "$_hermes_env" ] && grep -q "^GITHUB_TOKEN=" "$_hermes_env"; then
      GITHUB_TOKEN=$(grep "^GITHUB_TOKEN=" "$_hermes_env" | head -1 | cut -d= -f2 | tr -d '\n\r')
    elif grep -q "github.com" ~/.git-credentials 2>/dev/null; then
      GITHUB_TOKEN=$(grep "github.com" ~/.git-credentials 2>/dev/null | head -1 | sed 's|https://[^:]*:\([^@]*\)@.*|\1|')
    fi
  fi
fi

REMOTE_URL=$(git remote get-url origin)
OWNER_REPO=$(echo "$REMOTE_URL" | sed -E 's|.*github\.com[:/]||; s|\.git$||')
OWNER=$(echo "$OWNER_REPO" | cut -d/ -f1)
REPO=$(echo "$OWNER_REPO" | cut -d/ -f2)
```

---

## 1. Reviewing Local Changes (Pre-Push)

This is pure `git` — works everywhere, no API needed.

### Get the Diff

```bash
# Staged changes (what would be committed)
git diff --staged

# All changes vs main (what a PR would contain)
git diff main...HEAD

# File names only
git diff main...HEAD --name-only

# Stat summary (insertions/deletions per file)
git diff main...HEAD --stat
```

### Review Strategy

1. **Get the big picture first:**

```bash
git diff main...HEAD --stat
git log main..HEAD --oneline
```

2. **Review file by file** — use `read_file` on changed files for full context, and the diff to see what changed:

```bash
git diff main...HEAD -- src/auth/login.py
```

3. **Check for common issues:**

```bash
# Debug statements, TODOs, console.logs left behind
git diff main...HEAD | grep -n "print(\|console\.log\|TODO\|FIXME\|HACK\|XXX\|debugger"

# Large files accidentally staged
git diff main...HEAD --stat | sort -t'|' -k2 -rn | head -10

# Secrets or credential patterns
git diff main...HEAD | grep -in "password\|secret\|api_key\|token.*=\|private_key"

# Merge conflict markers
git diff main...HEAD | grep -n "<<<<<<\|>>>>>>\|======="
```

4. **Present structured feedback** to the user.

---

## 2. Multi-Agent Parallel Review (6 Dimensions)

When reviewing a PR or local changes, launch **up to 6 specialized reviewers** in parallel using `delegate_task` batch mode. Each reviewer focuses on one dimension, deeply searching the codebase for that class of problem.

### The 6 Review Dimensions

| #   | Dimension          | Agent Focus                                                                                    | Confidence Threshold    |
| --- | ------------------ | ---------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | **Comments**       | Verify comment accuracy, identify comment rot, check documentation completeness                | ≥ 80                    |
| 2   | **Tests**          | Behavioral test coverage, critical gaps, test quality and resilience                           | Criticality ≥ 8         |
| 3   | **Errors**         | Silent failures, empty catch blocks, inappropriate fallbacks, missing error logging            | Severity: CRITICAL/HIGH |
| 4   | **Types**          | Type design quality: encapsulation, invariant expression, usefulness, enforcement (rated 1-10) | All 4 axes ≥ 6          |
| 5   | **Quality**        | CLAUDE.md compliance, bug detection, style violations, code duplication                        | Confidence ≥ 80         |
| 6   | **Simplification** | Unnecessary complexity, redundant abstractions, overly clever code, nested ternaries           | Risk: SAFE/CAREFUL only |

### Launching Parallel Reviews

Use `delegate_task` batch mode — pass all applicable tasks in one `tasks` array so they run concurrently. Give **every** reviewer the **complete diff** (not fragments — cross-file issues hide in the gaps) plus the absolute repo path.

Each reviewer gets `terminal`, `file`, and `search` toolsets.

### Dimension 1: Comment Analyzer

> Review this diff for code comment accuracy. For every comment in the changed code:
>
> 1. Cross-reference claims against actual code implementation
> 2. Check function signatures match documented parameters
> 3. Verify edge cases mentioned are actually handled
> 4. Flag comments that merely restate obvious code
> 5. Identify misleading or outdated references
>
> Output: Critical Issues (factually incorrect), Improvement Opportunities, Recommended Removals, Positive Findings.

### Dimension 2: Test Coverage Analyzer

> Review this diff for test coverage quality. Focus on behavioral coverage, not line coverage.
> Look for:
>
> - Untested error handling paths that could cause silent failures
> - Missing edge case coverage for boundary conditions
> - Uncovered critical business logic branches
> - Tests too tightly coupled to implementation
>
> Rate each gap 1-10 (10 = critical, must add). Output: Summary, Critical Gaps (8-10), Important Improvements (5-7), Test Quality Issues, Positive Observations.

### Dimension 3: Silent Failure Hunter

> Review this diff for silent failures and inadequate error handling.
> Systematically locate:
>
> - All try-catch blocks and error callbacks
> - All fallback logic and default values used on failure
> - Empty catch blocks (absolutely forbidden)
> - Returning null/undefined on error without logging
> - Optional chaining that might hide errors
>
> For each issue: Location, Severity (CRITICAL/HIGH/MEDIUM), Hidden Errors, User Impact, Recommendation with corrected code example.

### Dimension 4: Type Design Analyzer

> Review any new or modified types for design quality.
> Rate each type on 4 axes (1-10):
>
> - **Encapsulation**: Are internals hidden? Can invariants be violated from outside?
> - **Invariant Expression**: How clearly communicated? Compile-time where possible?
> - **Invariant Usefulness**: Do they prevent real bugs? Aligned with business requirements?
> - **Invariant Enforcement**: Checked at construction? All mutation points guarded?
>
> Flag: anemic domain models, types exposing mutable internals, invariants enforced only via docs.

### Dimension 5: Code Quality Reviewer

> Review this diff for adherence to project guidelines and general code quality.
> Check:
>
> - Style violations and naming conventions
> - Actual bugs: logic errors, null handling, race conditions, memory leaks
> - Code duplication and missing critical error handling
> - Accessibility problems
>
> **Only report issues with confidence ≥ 80** (scored 0-100).
> Group by severity: Critical (90-100), Important (80-89).

### Dimension 6: Code Simplifier

> Review this diff for unnecessary complexity.
> Look for:
>
> - Redundant state or caches that don't need to exist
> - Parameter sprawl where function should be restructured
> - Copy-paste-with-variation (near-duplicate blocks)
> - AI-generated slop: comments restating code, unnecessary defensive null-checks, `as any` casts
> - Overly compact code (nested ternaries, dense one-liners)
>
> Apply Chesterton's Fence: before flagging removal, run `git blame` to understand why it exists.
> Rate each finding: SAFE (auto-apply), CAREFUL (apply with verification), RISKY (flag for human review).

### Aggregation and Filtering

After all reviewers return:

1. **Merge** findings, deduplicating where reviewers overlap
2. **Filter by confidence** — discard findings below threshold (see table above)
3. **Resolve conflicts** — resolution order: correctness > user's stated focus > readability > micro-perf
4. **Present** in the structured format (Critical / Warnings / Suggestions / Looks Good)

---

## 3. Review Output Format

When reviewing, present findings in this structure:

```
## Code Review Summary

**Dimensions reviewed:** comments, tests, errors, types, quality, simplification

### Critical
- **src/auth.py:45** — SQL injection: user input passed directly to query. [quality: 95]
  Suggestion: Use parameterized queries.

### Warnings
- **src/models/user.py:23** — Password stored in plaintext. [quality: 88]
  Use bcrypt or argon2.
- **src/api/routes.py:112** — No rate limiting on login endpoint. [errors: CRITICAL]
  Empty catch block silently swallows auth failures.

### Suggestions
- **src/utils/helpers.py:8** — Duplicates logic in `src/core/utils.py:34`. [reuse: SAFE]
  Consolidate.
- **tests/test_auth.py** — Missing edge case: expired token test. [tests: 7/10]

### Looks Good
- Clean separation of concerns in the middleware layer
- Good test coverage for the happy path
- Type invariants well-enforced in the new UserAccount model
```

---

## 4. Reviewing a Pull Request on GitHub

### View PR Details

**With gh:**

```bash
gh pr view 123
gh pr diff 123
gh pr diff 123 --name-only
```

**With git + curl:**

```bash
PR_NUMBER=123

# Get PR details
curl -s \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER \
  | python3 -c "
import sys, json
pr = json.load(sys.stdin)
print(f\"Title: {pr['title']}\")
print(f\"Author: {pr['user']['login']}\")
print(f\"Branch: {pr['head']['ref']} -> {pr['base']['ref']}\")
print(f\"State: {pr['state']}\")
print(f\"Body:\n{pr['body']}\")"

# List changed files
curl -s \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER/files \
  | python3 -c "
import sys, json
for f in json.load(sys.stdin):
    print(f\"{f['status']:10} +{f['additions']:-4} -{f['deletions']:-4}  {f['filename']}\")"
```

### Check Out PR Locally for Full Review

This works with plain `git` — no `gh` needed:

```bash
# Fetch the PR branch and check it out
git fetch origin pull/123/head:pr-123
git checkout pr-123

# Now you can use read_file, search_files, run tests, etc.

# View diff against the base branch
git diff main...pr-123
```

**With gh (shortcut):**

```bash
gh pr checkout 123
```

### Leave Comments on a PR

**General PR comment — with gh:**

```bash
gh pr comment 123 --body "Overall looks good, a few suggestions below."
```

**General PR comment — with curl:**

```bash
curl -s -X POST \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/issues/$PR_NUMBER/comments \
  -d '{"body": "Overall looks good, a few suggestions below."}'
```

### Leave Inline Review Comments

**Single inline comment — with gh (via API):**

```bash
HEAD_SHA=$(gh pr view 123 --json headRefOid --jq '.headRefOid')

gh api repos/$OWNER/$REPO/pulls/123/comments \
  --method POST \
  -f body="This could be simplified with a list comprehension." \
  -f path="src/auth/login.py" \
  -f commit_id="$HEAD_SHA" \
  -f line=45 \
  -f side="RIGHT"
```

**Single inline comment — with curl:**

```bash
# Get the head commit SHA
HEAD_SHA=$(curl -s \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['head']['sha'])")

curl -s -X POST \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER/comments \
  -d "{
    \"body\": \"This could be simplified with a list comprehension.\",
    \"path\": \"src/auth/login.py\",
    \"commit_id\": \"$HEAD_SHA\",
    \"line\": 45,
    \"side\": \"RIGHT\"
  }"
```

### Submit a Formal Review (Approve / Request Changes)

**With gh:**

```bash
gh pr review 123 --approve --body "LGTM!"
gh pr review 123 --request-changes --body "See inline comments."
gh pr review 123 --comment --body "Some suggestions, nothing blocking."
```

**With curl — multi-comment review submitted atomically:**

```bash
HEAD_SHA=$(curl -s \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['head']['sha'])")

curl -s -X POST \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews \
  -d "{
    \"commit_id\": \"$HEAD_SHA\",
    \"event\": \"COMMENT\",
    \"body\": \"Code review from Hermes Agent\",
    \"comments\": [
      {\"path\": \"src/auth.py\", \"line\": 45, \"body\": \"Use parameterized queries to prevent SQL injection.\"},
      {\"path\": \"src/models/user.py\", \"line\": 23, \"body\": \"Hash passwords with bcrypt before storing.\"},
      {\"path\": \"tests/test_auth.py\", \"line\": 1, \"body\": \"Add test for expired token edge case.\"}
    ]
  }"
```

Event values: `"APPROVE"`, `"REQUEST_CHANGES"`, `"COMMENT"`

The `line` field refers to the line number in the _new_ version of the file. For deleted lines, use `"side": "LEFT"`.

---

## 5. Review Checklist

When performing a code review (local or PR), systematically check:

### Correctness

- Does the code do what it claims?
- Edge cases handled (empty inputs, nulls, large data, concurrent access)?
- Error paths handled gracefully?

### Security

- No hardcoded secrets, credentials, or API keys
- Input validation on user-facing inputs
- No SQL injection, XSS, or path traversal
- Auth/authz checks where needed

### Code Quality

- Clear naming (variables, functions, classes)
- No unnecessary complexity or premature abstraction
- DRY — no duplicated logic that should be extracted
- Functions are focused (single responsibility)

### Testing

- New code paths tested?
- Happy path and error cases covered?
- Tests readable and maintainable?

### Performance

- No N+1 queries or unnecessary loops
- Appropriate caching where beneficial
- No blocking operations in async code paths

### Documentation

- Public APIs documented
- Non-obvious logic has comments explaining "why"
- README updated if behavior changed

---

## 6. Pre-Push Review Workflow

When the user asks you to "review the code" or "check before pushing":

1. `git diff main...HEAD --stat` — see scope of changes
2. `git diff main...HEAD` — read the full diff
3. For each changed file, use `read_file` if you need more context
4. Apply the checklist above
5. Present findings in the structured format (Critical / Warnings / Suggestions / Looks Good)
6. If critical issues found, offer to fix them before the user pushes

---

## 7. PR Review Workflow (End-to-End)

When the user asks you to "review PR #N", "look at this PR", or gives you a PR URL, follow this recipe:

### Step 1: Set up environment

```bash
source "${HERMES_HOME:-$HOME/.hermes}/skills/github/github-auth/scripts/gh-env.sh"
# Or run the inline setup block from the top of this skill
```

### Step 2: Gather PR context

Get the PR metadata, description, and list of changed files to understand scope before diving into code.

**With gh:**

```bash
gh pr view 123
gh pr diff 123 --name-only
gh pr checks 123
```

**With curl:**

```bash
PR_NUMBER=123

# PR details (title, author, description, branch)
curl -s -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$GH_OWNER/$GH_REPO/pulls/$PR_NUMBER

# Changed files with line counts
curl -s -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$GH_OWNER/$GH_REPO/pulls/$PR_NUMBER/files
```

### Step 3: Check out the PR locally

```bash
git fetch origin pull/$PR_NUMBER/head:pr-$PR_NUMBER
git checkout pr-$PR_NUMBER
```

### Step 4: Determine applicable review dimensions

Based on changes, select which of the 6 dimensions to run:

| Change Type            | Applicable Dimensions   |
| ---------------------- | ----------------------- |
| Any code change        | quality (always)        |
| Test files modified    | tests                   |
| Comments/docs added    | comments                |
| Error handling changed | errors                  |
| Types added/modified   | types                   |
| After passing review   | simplification (polish) |

For small PRs (<100 lines), run all 6. For large PRs, run quality + the most relevant 1-2 others.

### Step 5: Launch parallel review agents

Use `delegate_task` batch mode with the selected dimensions. Give each reviewer the full diff and repo path.

### Step 6: Run automated checks locally

```bash
# Run tests if there's a test suite
python -m pytest 2>&1 | tail -20
# or: npm test, cargo test, go test ./..., etc.

# Run linter if configured
ruff check . 2>&1 | head -30
# or: eslint, clippy, etc.
```

### Step 7: Aggregate results and post review

Collect findings from all dimensions, filter by confidence, and submit as a formal review with inline comments.

**With gh:**

```bash
# If no issues — approve
gh pr review $PR_NUMBER --approve --body "Reviewed by Hermes Agent. Code looks clean."

# If issues found — request changes with inline comments
gh pr review $PR_NUMBER --request-changes --body "Found a few issues — see inline comments."
```

**With curl — atomic review with multiple inline comments:**

```bash
HEAD_SHA=$(curl -s -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$GH_OWNER/$GH_REPO/pulls/$PR_NUMBER \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['head']['sha'])")

curl -s -X POST \
  -H "Authorization: token $GITHUB_TOKEN" \
  https://api.github.com/repos/$GH_OWNER/$GH_REPO/pulls/$PR_NUMBER/reviews \
  -d "{
    \"commit_id\": \"$HEAD_SHA\",
    \"event\": \"REQUEST_CHANGES\",
    \"body\": \"## Hermes Agent Review\n\n2 issues, 1 suggestion. See inline comments.\",
    \"comments\": [
      {\"path\": \"src/auth.py\", \"line\": 45, \"body\": \"🔴 **Critical:** SQL injection — use parameterized queries.\"},
      {\"path\": \"src/models.py\", \"line\": 23, \"body\": \"⚠️ **Warning:** Password stored without hashing.\"},
      {\"path\": \"src/utils.py\", \"line\": 8, \"body\": \"💡 **Suggestion:** Duplicates logic in core/utils.py:34.\"}
    ]
  }"
```

### Step 8: Also post a summary comment

```bash
gh pr comment $PR_NUMBER --body "$(cat <<'EOF'
## Code Review Summary

**Verdict: Changes Requested** (2 issues, 1 suggestion)
**Dimensions:** quality, errors, simplification

### 🔴 Critical
- **src/auth.py:45** — SQL injection vulnerability [confidence: 95]

### ⚠️ Warnings
- **src/models.py:23** — Plaintext password storage [confidence: 88]

### 💡 Suggestions
- **src/utils.py:8** — Duplicated logic, consider consolidating [SAFE]

### ✅ Looks Good
- Clean API design
- Good error handling in the middleware layer

---
*Reviewed by Hermes Agent — 6-dimension parallel review*
EOF
)"
```

### Step 9: Clean up

```bash
git checkout main
git branch -D pr-$PR_NUMBER
```

### Decision: Approve vs Request Changes vs Comment

- **Approve** — no critical or warning-level issues across any dimension
- **Request Changes** — any critical or warning-level issue that should be fixed before merge
- **Comment** — observations and suggestions, but nothing blocking (use for drafts)

## Folded-in references

Each was a standalone skill, consolidated here — read on demand:

- [requesting-code-review](references/requesting-code-review/GUIDE.md) — Use when preparing to commit, push, or ship code. Pre-commit review: 25+ security pattern scan, baseline-aware
