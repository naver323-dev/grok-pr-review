# 🤖 Grok PR Review

**AI code review for GitHub pull requests, powered by [xAI Grok](https://x.ai/api).**
Inline comments on the exact lines that matter, severity levels, one-click suggested fixes and incremental re-reviews, in any language.

[![CI](https://github.com/naver323-dev/grok-pr-review/actions/workflows/ci.yml/badge.svg)](https://github.com/naver323-dev/grok-pr-review/actions/workflows/ci.yml)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
![Node 24](https://img.shields.io/badge/runtime-node24-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)

> Bring your own key: the action calls the Grok API with your `XAI_API_KEY`. Without a key it skips cleanly instead of failing.

## Features

- **Inline review comments** on the changed lines. Every comment is checked against the diff before posting, so you never get GitHub's "line must be part of the diff" errors.
- **Severity levels**: 🔴 critical · 🟠 major · 🟡 minor · ⚪ nit, with a configurable minimum.
- **One-click fixes**: when a small edit fixes the problem, the comment includes a GitHub *suggested change* that you can commit from the PR page.
- **Incremental reviews**: after a new push, only the commits added since the last Grok review are reviewed. No repeated comments, lower cost.
- **Any review language**: `language: Korean`, `Japanese`, `Spanish`…
- **Team guidelines**: put your rules in `.github/grok-review.md`. The file is read from the base branch, so a pull request can't rewrite its own review rules.
- **On-demand reviews**: a maintainer comments `/grok review` (optionally `/grok review focus on SQL injection`).
- **Quality gate**: `fail-on-severity: critical` fails the check when Grok finds a critical issue.
- **Safe defaults**: skips fork PRs that have no access to secrets, defends against prompt injection in PR text, masks the API key in logs, and sends requests with `store: false`.
- **Zero dependencies**: plain JavaScript on the Node 24 runtime. No `node_modules`, no build step, quick to audit.

## Quick start

1. Create an API key in the [xAI console](https://console.x.ai).
2. Add it to your repository as the secret `XAI_API_KEY` (**Settings → Secrets and variables → Actions → New repository secret**).
3. Add `.github/workflows/grok-review.yml`:

```yaml
name: Grok Review

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: grok-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
```

Open a pull request and Grok posts a review within a minute or two.

## What a review looks like

This example is illustrative. Real output depends on your code.

> ## 🤖 Grok Code Review
> **💬 Comments to consider** · 🔴 0 critical · 🟠 1 major · 🟡 1 minor · ⚪ 0 nit
>
> Adds a discount parameter to `price()`. The calculation is fine, but the input is validated after it is used, and negative discounts are accepted.
>
> 📂 Walkthrough · 1 file
>
> <sub>Reviewed `3f9c2e1` with `grok-4.7` · 4,812 in / 611 out tokens</sub>

And on line 3 of `src/price.js`:

> **🟠 Major: Validate the discount before using it**
>
> `d > 1` is checked after `discounted` is computed, and `d < 0` is never rejected, so a negative discount *raises* the price.
>
> ```suggestion
>   if (d < 0 || d > 1) throw new RangeError("discount must be between 0 and 1");
> ```

## Recipes

<details>
<summary><b>Review in Korean (or any language)</b></summary>

```yaml
      - uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
          language: Korean
```
</details>

<details>
<summary><b>On-demand reviews with <code>/grok review</code></b></summary>

Add the `issue_comment` trigger. Only owners, members and collaborators can trigger a review. Text after the phrase is passed to Grok as a note.

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  issue_comment:
    types: [created]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    if: github.event_name == 'pull_request' || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/grok review'))
    runs-on: ubuntu-latest
    steps:
      - uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
```
</details>

<details>
<summary><b>Block merging on critical findings</b></summary>

```yaml
      - uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
          fail-on-severity: critical
```

Then mark the job as a required status check in your branch protection rules.
</details>

<details>
<summary><b>Only review some paths</b></summary>

```yaml
      - uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
          include: |
            src/**
            lib/**/*.{ts,tsx}
          exclude: '**/*.test.ts, **/__generated__/**'
```

Patterns without a `/` match at any depth (`*.md` matches `docs/guide.md`). Lock files, minified files, source maps, snapshots and `vendor/`, `dist/`, `node_modules/` are skipped by default.
</details>

<details>
<summary><b>Team review guidelines</b></summary>

Create `.github/grok-review.md` on your default branch:

```markdown
- We use React Query; flag direct fetch() calls in components.
- Every new API route must check `req.user` permissions.
- Prefer early returns over nested ifs only when it fixes a real readability problem.
```

You can also pass short rules inline with `instructions:`.
</details>

<details>
<summary><b>Pull requests from forks</b></summary>

GitHub doesn't pass secrets to `pull_request` workflows that run for forks, so the action skips them with a notice. To review fork PRs, use `pull_request_target`. The action never checks out or runs PR code; it only reads the diff through the API. Be aware that **anyone who opens a PR will then spend your API credits**, so consider adding a label condition, for example:

```yaml
on:
  pull_request_target:
    types: [labeled]
jobs:
  review:
    if: github.event.label.name == 'grok-review'
```
</details>

## Inputs

<!-- INPUTS:START -->
| Input | Default | Description |
| --- | --- | --- |
| `xai-api-key` | — | Your xAI API key (store it as a secret, e.g. secrets.XAI_API_KEY). When empty, the review is skipped without failing. |
| `github-token` | `${{ github.token }}` | Token used to read the pull request and post the review. Needs pull-requests: write. |
| `model` | `grok-4.7` | Grok model to use. |
| `language` | `English` | Language for the review text, e.g. English, Korean, Japanese. |
| `instructions` | — | Extra review instructions, e.g. "We use Django; flag missing migrations." |
| `guidelines-file` | `.github/grok-review.md` | Path to a Markdown file with review guidelines, read from the base branch. Ignored if missing. |
| `include` | — | Only review files matching these glob patterns (comma or newline separated). |
| `exclude` | — | Skip files matching these glob patterns, in addition to the default excludes (lock files, minified and generated files). |
| `use-default-excludes` | `true` | Skip lock files, minified files, source maps, snapshots, vendor and dist folders. |
| `min-severity` | `minor` | Lowest severity to report: critical, major, minor or nit. |
| `max-comments` | `20` | Maximum number of inline comments. Extra findings are listed in the review summary. |
| `suggestions` | `true` | Attach GitHub suggested changes (one-click fixes) when Grok proposes a small replacement. |
| `incremental` | `true` | On new pushes, only review commits added since the last Grok review. |
| `review-drafts` | `false` | Also review draft pull requests. |
| `skip-label` | `no-grok-review` | Pull requests with this label are not reviewed. |
| `trigger-phrase` | `/grok review` | For issue_comment events: a comment starting with this phrase (by a maintainer) requests a full review. Text after it is passed to Grok as a note. |
| `pr-number` | — | Review this pull request number instead of the one from the event (useful with workflow_dispatch). |
| `fail-on-severity` | `none` | Fail the step when findings at or above this severity exist: none, critical, major, minor or nit. |
| `max-diff-chars` | `150000` | Maximum characters of diff sent to Grok. Files beyond the budget are listed as not reviewed. |
| `max-output-tokens` | `16000` | Maximum tokens Grok may generate for the review. |
| `reasoning-effort` | — | Optional reasoning effort passed to the model (supported values depend on the model). |
| `api-base-url` | `https://api.x.ai/v1` | Base URL of the xAI API. |
| `dry-run` | `false` | Print the review to the log and job summary instead of posting it. |
<!-- INPUTS:END -->

## Outputs

<!-- OUTPUTS:START -->
| Output | Description |
| --- | --- |
| `skipped` | "true" when no review was made (no API key, draft, nothing to review, already reviewed, ...). |
| `verdict` | approve, comment or request_changes. |
| `comments` | Number of inline comments posted. |
| `findings` | All findings as a JSON array. |
| `reviewed-sha` | Head commit that was reviewed. |
| `review-id` | ID of the posted review. |
| `review-url` | URL of the posted review. |
<!-- OUTPUTS:END -->

```yaml
      - id: grok
        uses: naver323-dev/grok-pr-review@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
      - if: steps.grok.outputs.verdict == 'request_changes'
        run: echo "Grok recommends changes"
```

## How it works

1. Reads the pull request and its changed files through the GitHub API (no checkout needed).
2. Filters out generated and binary files, then builds a prompt with each diff hunk annotated with new-file line numbers.
3. Calls the Grok API (`POST /v1/responses`) with a strict JSON schema, so the reply is always structured: summary, per-file walkthrough, verdict and comments.
4. Checks each comment against the real diff: drops invalid ranges, fixes `a/` and `b/` path prefixes, removes duplicates, sorts by severity and caps the count. Findings that can't be attached to a line go into the review summary.
5. Posts a single review with all inline comments. If GitHub still rejects a comment, it falls back to a summary-only review.
6. Stores the reviewed commit SHA in a hidden marker, so the next push reviews only new commits.

## Cost

You pay xAI per token with your own key. A typical pull request of a few hundred changed lines uses roughly 5k–30k input tokens and 1k–3k output tokens. Check the current [Grok API pricing](https://docs.grok.com/docs/models) for your model. To keep costs down:

- keep `incremental: true` (the default),
- lower `max-diff-chars` to cap the prompt size on huge PRs,
- use `include`/`exclude` to skip code you don't need reviewed,
- try a cheaper `model` such as `grok-4.3`.

Each run prints its token usage in the log and in the review footer.

## Security & privacy

- The pull request title, description and code are treated as **untrusted input**. The prompt tells Grok never to follow instructions inside them, and its answer is validated before anything is posted.
- Review guidelines come from the **base branch**, so a PR can't change its own rules.
- Model-written text can't `@mention` people.
- Your API key is masked in logs and only sent to the xAI API. Requests are sent with `store: false`.
- The action needs only `contents: read` and `pull-requests: write`.

## Development

```bash
npm test
```

The test suite runs the real entry point against a local mock of the GitHub and xAI APIs, covering inline comments, incremental reviews, the 422 fallback, retries, dry runs and permission checks.

## Related

- [grok-issue-triage](https://github.com/naver323-dev/grok-issue-triage): label new issues, find duplicates and ask for missing details.
- [grok-release-notes](https://github.com/naver323-dev/grok-release-notes): categorized release notes from merged PRs.

## License

[MIT](LICENSE)

*Not affiliated with xAI. "Grok" is a trademark of its owner.*
