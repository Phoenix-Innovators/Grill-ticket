# Automated AI review of pull requests

Proposal · nothing here is switched on. It needs the Product Lead's approval, the Security team's review, and a one-time setup (see [What is needed](#what-is-needed)).

## What it does

When someone opens or updates a pull request into `main`, an AI reviewer reads the change and looks for real problems: bugs, missing permission checks, Forge permissions that are too broad, unsafe database access, a screen that calls a backend function that does not exist, secrets, and private data leaking into logs. It skips style, because ESLint already covers that.

It leaves its comments on the pull request. It also sets one status on the newest commit, called **ai-review**:

| Status | Meaning | Can it merge? |
| --- | --- | --- |
| Success | The review finished and found nothing blocking | Yes |
| Failure | The review finished and found blocking problems | No |
| Error | The review failed, was skipped, was cut short, gave unreadable output, or did not cover the whole change | No |
| Pending | The review is running, or the pull request is a draft | No |

A comment being posted does not count as a pass. Only a complete, readable review with nothing blocking gives Success. A new commit starts with no status, so an old result can never approve new code.

## What counts as blocking

The AI reports each finding with a confidence from 0 to 10 (findings under 6 are dropped).

- **Blocking:** a finding with confidence 8 or more, a finding with no usable confidence, any security concern, or an overall "high risk".
- **Advisory:** findings at 6 or 7. They appear as comments but do not block.
- **Error (not a pass):** missing or unreadable output, files the AI did not fully read, a failed part of the review, a provider outage, or running out of budget.

These thresholds are a starting point. The evaluation below decides whether to change them.

## Rules for special cases (decisions for the Product Lead)

| Case | What happens | Why |
| --- | --- | --- |
| Pull request from a fork | Blocked with an error. A maintainer pushes the branch to this repo instead. | Forks cannot use the secret key, and the review must not run untrusted code with it. |
| Draft pull request | Pending until it is marked ready | Saves cost. Drafts cannot merge anyway. |
| Dependabot version bump | Passes with the message "Not AI-reviewed by policy". Only if every commit is a verified Dependabot commit, `package.json` changes nothing except plain version numbers (no scripts, no new keys, no git or file dependencies), every lockfile address points at the npm registry, and no new package that runs code on install appears. Install, lint, audit and dependency review still run. | The diff is a lockfile, which the AI cannot judge. Any other Dependabot change gets the normal review. A teammate who pushes to a Dependabot branch is covered by the limit below. |
| Only deleted files, docs (`.md`, `.txt`), or file types the AI tool skips | Passes with the message "Nothing for the AI to review". Switch off with `allowNothingToReview` in `config.json`. | We chose not to pay for a docs-only review. The AI tool itself skips lockfiles (any folder), minified files (`.min.js`), source maps, images and similar without saying so, so the gate must not count them as reviewed. Docs next to code are still reviewed. |
| Very large pull request (over 1,500 changed lines) | Blocked with an error before any money is spent. Split it. | Large changes get cut short, so the review would be incomplete. |
| Two open pull requests on the same commit | Blocked until one is closed | One status cannot serve two pull requests. |
| Title edit | Ignored. Changing the target branch triggers a new review. | Avoids paying twice. |

## What it cannot do

- **A teammate with write access can post a fake green status.** GitHub does not let us restrict who sets this kind of status. The AI check protects against mistakes, outside contributors and bots, not against a malicious maintainer. A dedicated GitHub App would close this gap and can be added later.
- **The AI can be steered.** Text in a pull request title, description or code comments can try to talk the model into saying "no problems". The instructions tell it to ignore such text, but treat the AI as a filter, not a guard. Human code-owner review stays in place for sensitive files.
- **It reads the diff only.** It does not run the code or the tests.
- **A new package that runs code on install, or a lockfile-only change, is not judged by the AI.** The Dependabot rule above sends those to a normal review, but a normal review of a lockfile is weak. Use the dependency review and audit checks for that.

## How it is built, in plain terms

1. **Decide first, spend later.** A small script checks the rules above before any AI call.
2. **Run the AI tool.** [PR-Agent](https://github.com/The-PR-Agent/pr-agent) runs from a pinned, checksum-locked container image, using a model on OpenRouter. The model name lives in one settings file and can change at any time.
3. **Judge the result.** The same script reads PR-Agent's JSON output and sets the status. It never trusts a comment on its own.
4. **Fail closed.** If any step fails, is cancelled or times out, the status becomes Error.

Why the review cannot be tampered with by the pull request author:

- The workflow, script, settings and instructions are read from the default branch, not from the pull request. A pull request that edits them is reviewed under the old rules.
- Those files need approval from the Security team (CODEOWNERS).
- The workflow never checks out or runs the pull request's code. It reads the diff over the GitHub API.
- PR-Agent is told to ignore any settings file inside the repository.
- The OpenRouter key sits in a GitHub environment that only the default branch can use, not in the general secrets list, so a teammate's test branch cannot read it.
- Every action is pinned to a full commit ID, and the container image is pinned by checksum.

## Choosing a model

Prices are per million tokens, read from OpenRouter on 2026-12-06. Each model is sold by many providers at very different prices, and a request is sent to one of the cheaper ones at random, so the real cost varies.

| | DeepSeek V4.1 Flash | GLM 5.3 Flash | Claude Sonnet 5.5 |
| --- | --- | --- | --- |
| OpenRouter ID | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | `anthropic/claude-sonnet-5.5` |
| Input, cheapest to dearest | $0.05 to $0.58 | $0.04 to $0.39 | $2 (same everywhere) |
| Output, cheapest to dearest | $0.20 to $2.40 | $0.08 to $1.33 | $10 (same everywhere) |
| Reasoning | Optional, off possible | Always on, defaults to the highest setting | Always on, defaults to "high" |
| Rough cost of one review* | about $0.003 to $0.03 | about $0.002 to $0.02 | about $0.10 to $0.15 |

*My estimate for a typical 30,000-token change with a few thousand tokens of output. It is not measured. The evaluation replaces it with real numbers, including reasoning tokens and retries.

For scale: a $5 key pays for roughly 40 Sonnet reviews, or hundreds of DeepSeek or GLM reviews.

**Result of the first full run (2026-12-06, 16 cases, one run each, re-checked by hand against the raw review text):** all three models behaved the same at the gate. Every planted-bug case was blocked, every clean case passed, and no output was unreadable. They differ in how many of the individual planted bugs they found, in cost and in speed.

| | DeepSeek V4.1 Flash | GLM 5.3 Flash | Claude Sonnet 5.5 |
| --- | --- | --- | --- |
| Planted bugs found | 10 of 12 | 10 of 12 | **11 of 12** |
| Found the missing access check (authorization) | no | no | **yes** |
| Cost of 15 reviews | $0.058 | $0.041 | $0.236 |
| Median / slowest review | 17 s / 71 s | 29 s / 126 s | 15 s / 24 s |

Per-case detail, what each model missed, and what the run confirmed are in `tools/ai-review-eval/RESULTS.md`. An earlier version of these numbers was wrong in both directions because of a scoring fault. It was caught by reading the raw text and is fixed.

**Starting model: Claude Sonnet 5.5.** Three reasons:
- **It is the only model that flagged the missing access check.** Authorization is the main thing this reviewer must catch. DeepSeek and GLM described the same client-supplied ticket key only as an injection route.
- **It is the fastest and steadiest.** Its slowest review took 24 seconds. GLM's took 126 seconds, close to the 120-second limit on one model call, and a review that times out ends as Error and blocks the merge until it is re-run.
- **Its cost is predictable.** It is a fixed price per token, with few output tokens. Reviews of small changes cost about 1 to 2 cents, and the one larger real pull request cost 3.7 cents. A $5 key buys about 130 reviews of that larger size. The cheap models were 4 to 6 times cheaper here, but their price depends on which provider OpenRouter picks, and could have been anywhere from 1.5 to 27 times cheaper.

That is dearer than the cheap models, but still cents per review. If cost matters more later, the cheap models can review ordinary changes while Sonnet reviews pull requests that touch sensitive files. That is deliberately left out of the first version. Switching models is a one-line change in `config.json`.

This is one run per case, so treat it as a first read. The deciding rule:

1. Reject any model whose output is unreadable or incomplete in more than a few runs. (None were.)
2. Among the rest, take the cheapest model that catches nearly all the seeded security and permission bugs and raises at most a couple of false alarms.
3. If a cheap model misses security or permission bugs that Sonnet catches, use Sonnet. (That happened: the access check.)

All three missed one planted bug: the manifest has no permission for the new external call. The reviewer is a filter, not a replacement for the Security team's review of manifest changes, which CODEOWNERS still requires.

## The evaluation

`tools/ai-review-eval/` holds 16 test changes: 7 clean, 7 with planted bugs, and 2 copies of real merged pull requests. The bugs cover missing authorization, broad Forge permissions, SQL built from user input, a screen calling a function that does not exist, a leaked key, private text in logs, and the AI approving its own work.

For each model it measures: bugs found and missed, false alarms, how often the output was readable and complete, time, and the real cost taken from the OpenRouter key's usage before and after each run. It also feeds each result through the production gate, to see whether the gate would have blocked or passed it.

It runs in a separate private sandbox repository, never in this one. The key itself caps spending at $5. The first full run cost $0.33.

Limits: 16 cases is a small sample, planted bugs are easier than real ones, and models vary between runs. A repeat run on the bug cases would show how stable the numbers are. Treat the result as a first read, not proof.

## What is needed

Done so far: the evaluation key (with its $5 limit), the `ai-review` environment limited to `main` holding that key, the private sandbox repository, and Docker on the evaluation machine. Still to do: Security's review of this pull request, the privacy setting if not yet confirmed, a separate production key with a daily limit, the `AI_REVIEW_ENABLED` variable, and the required check. None of it needs a key to be shared in chat.

| What | Who | Notes |
| --- | --- | --- |
| A dedicated OpenRouter key with a $5 credit limit, used for nothing else | Brie | Create it in the OpenRouter dashboard (or with a management key). Check that the key has a "credit limit" field. |
| OpenRouter privacy setting: do not route to providers that train on prompts | Brie | https://openrouter.ai/settings/privacy. The code in pull requests is sent to the model provider. Do not use real customer data in tickets or code. |
| A GitHub environment named `ai-review`, limited to the `main` branch, holding the secret `OPENROUTER_API_KEY` | Repo admin | Add the key by typing it into `gh secret set OPENROUTER_API_KEY --env ai-review` yourself. |
| A repository variable `AI_REVIEW_ENABLED=true` to turn the workflow on | Repo admin | Until it is set, the workflow does nothing. |
| When adding `ai-review` as a required check, choose "any source" | Repo admin | The two existing required checks are pinned to the GitHub Actions app. A commit status has no app, so pinning would block everything. |
| A private sandbox repository for the evaluation, and Docker on the machine that runs it | Repo admin | Docker is not installed on the machine used to prepare this. |
| Security team review of the workflow, script and CODEOWNERS change | Security | CODEOWNERS now covers these files. |
| Add `ai-review` as a required check on `main` | Repo admin | Only after a trial period. If it is added before the workflow is merged and enabled, every pull request is blocked. |

## Rollout, step by step

1. Merge this proposal with the workflow switched off.
2. Run the small evaluation slice, then the full one, and choose the model.
3. Turn the workflow on (`AI_REVIEW_ENABLED=true`) without requiring it. Watch real pull requests for a week: false alarms, errors, cost.
4. Adjust thresholds, then add `ai-review` as a required check.
5. Add `staging` to the workflow when that branch exists and is protected.

If the key's limit runs out, every pull request shows Error and cannot merge. The fix is to raise the limit or replace the key. Keep that step written down. A merge queue is not supported.

## Files

| File | Purpose |
| --- | --- |
| `.github/workflows/ai-review.yml` | Runs the review and sets the status |
| `.github/ai-review/gate.mjs` | Decides, and posts the status |
| `.github/ai-review/gate.test.mjs` | Tests for the decisions and the workflow's safety rules |
| `.github/ai-review/config.json` | Model, thresholds, file rules, pinned image |
| `.github/ai-review/instructions.md` | What the AI looks for and what it ignores |
| `.github/CODEOWNERS` | Security approves changes to all of the above |
| `tools/ai-review-eval/` | The evaluation: cases, runner, scorer |

## Still unverified

Confirmed by the first real run: the shape of PR-Agent's output file, that the container can write it, that the pinned image runs with these settings, that the three model IDs work, and that `reasoning_effort=low` is accepted. Cost measurement works, with the caveats in `tools/ai-review-eval/RESULTS.md`.

Not yet confirmed:

- The workflow itself has not run on GitHub. Only the container and the gate logic have run, from the evaluation runner. The first real run happens when `AI_REVIEW_ENABLED` is switched on.
- Whether Dependabot pull requests can read the key is documented unclearly. If not, the key must also be added as a Dependabot secret.
- Whether a review that times out near the 120-second limit leaves the status as Error as intended. It should, but no run has timed out yet.
- How stable these results are. One run per case was done.
