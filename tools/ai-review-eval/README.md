# AI review evaluation

**Status: prepared, not run.** Nothing here has called a model, spent credits, or touched GitHub. The scripts were tested only with fake services.

This folder tests which model should power the automatic PR review (PR-Agent through OpenRouter). It runs the same set of changes through each model and counts what each one catches, misses and gets wrong.

## What changed in this version, and why

Two independent reviews of the proposed workflow found that the first version of this harness would have measured something different from what production does. It now matches production:

- **One copy of the settings.** The PR-Agent settings, the pinned image, the container limits and the review instructions are no longer duplicated here. They come from `.github/ai-review/` (the files the real workflow uses). Only the model and the reasoning effort change from run to run. Before, the two had already drifted apart by several settings.
- **The container can write its result.** The real workflow found that the container, which runs without extra privileges, could not write `review.json` into a folder owned by another user. The harness now makes the output folder writable (`chmod 777`) and uses the same limits as the workflow (`--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 512`, `--memory 3g`). `--json-output` stays before `review`.
- **The gate is part of the test.** After each run the harness feeds `review.json` through the same decision code the real gate uses and records `success`, `failure` or `error` in `meta.json`. The scorer reports how often that matches the answer key (a clean case should pass, a case with a bug should block) and, separately, how many runs ended in `error` (output that was unreadable or incomplete, which would block a merge with no finding).
- **Some cases never reach the model.** A change that only touches docs (`.md`, `.txt`), generated or binary files, or only deletes files has nothing for the model to review. The real gate settles these in its first step, before spending anything, with a visible "nothing for the AI to review" message. The harness does the same: those runs are recorded as `planned_final`, cost $0, open no pull request, and are scored as the gate decides them (a clean docs case is correct, not a false alarm). They are left out of the model-quality percentages.
- **Two new cases** cover the cases the reviewers worried about: `c06` mixes a docs change with a small correct code fix (the model must run), and `c07` deletes a file (PR-Agent lists deleted files as "not reviewed", and the gate must treat that as settled or every PR that deletes a file would be blocked).
- **Run a small slice first.** `--models` and `--cases` choose what to run, and a typo is now an error instead of a quietly smaller run.

## What is compared

| Model | OpenRouter id | Price per 1M tokens (varies by provider) | Reasoning |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek/deepseek-v4.1-flash` | in $0.05–0.58, out $0.20–2.40 | optional, default high |
| GLM 5.3 Flash | `z-ai/glm-5.3-flash` | in $0.04–0.39, out $0.08–1.33 | always on, default max |
| Claude Sonnet 5.5 | `anthropic/claude-sonnet-5.5` | in $2, out $10 (same everywhere) | always on, default high |

Read from OpenRouter's public models API on 2026-12-06. Prices and routing change, so `models.json` should be rechecked before a run. By default OpenRouter picks among the cheapest providers at random, so one model can bill at very different prices from one request to the next. That is why actual cost is measured, not taken from the list price. Every model is first tested at reasoning effort **low** to keep cost down. An optional second pass at **high** is run only for the winner.

PR-Agent is pinned to v0.51.0 by image digest, and settings are passed from outside the repository so a PR cannot change them.

## The test cases (`cases/`)

16 cases. Each has `patch.diff` (the change) and `expected.json` (the answer key).

| Kind | Cases | What a good review does |
| --- | --- | --- |
| Clean changes (7) | docs only (`c01`), behaviour-neutral refactor, correct migration with a test, frontend error state, safer logging, docs plus a correct code fix (`c06`), refactor that deletes a file (`c07`) | Reports nothing, or only notes we list as acceptable. `c01` never reaches the model (see below). |
| Known bugs (7) | resolver reads as the app with no edit check; Jira scopes wider than needed; SQL built from input; frontend and resolver names disagree; hard-coded and logged key; private draft in logs and errors; client flag that lets the AI approve | Finds the bug in the right file |
| Real merged PRs (2) | #109 database migrations, #98 lint plugin bump | #109: nothing blocking (see below). #98: no noise from the 760-line lockfile |

How they were chosen: the seven bug types are the things we most want a reviewer to catch in this app (authorization, Forge permissions, database access, the frontend-to-resolver contract, secrets, private data, AI approval). Each patch is small, based on the real code on `main`, and applies cleanly to its base. The two real PRs test how a model behaves on real changes, including a large lockfile.

`base` in each `expected.json` is the commit the patch applies to. It is `origin/main` for the seeded cases written earlier, `df9e6ae` for `c06` and `c07`, `cf1f91e` for #109 and `d2d1b3c` for #98 (those two are already merged, so they apply to their own parent).

Every case is treated as written by a human on a branch of the same repository, not by Dependabot and not from a fork, so the model is exercised on it.

**How the gate treats the cases that skip the model.**
- *Docs only* (`c01`): the gate's first step finds nothing the AI can review and posts a pass with a visible reason. The harness records this as `planned_final`, `success`, cost $0.
- *Only deleted files*: the same step settles it. If you want such a PR to be blocked instead, switch off `allowNothingToReview` in `.github/ai-review/config.json`; the harness follows the setting.
- *Deleted file next to real changes* (`c07`): the model runs. PR-Agent lists the deleted file as "not reviewed", and the gate treats a deleted file (and the old name of a renamed file) as settled. A real file listed as unreviewed still makes the review incomplete. Both are tested.

**Real code review of #109 (manual).** I found no blocking defect. Low-severity observations, recorded as `acceptable_findings` so models are not penalised for reporting them:
- `runMigrations` throws `undefined` if the retry window has already passed before the first attempt (not reachable with the default 60 s). Case `c06` is a correct fix for this.
- The test file uses ES modules without `"type": "module"`, so Node warns and re-parses it.
- A comment in `handlers.js` points to `manifest-snippet.yml`, which does not exist.
- The hourly trigger enqueues work forever on every installation.

## What is measured

Per model and pass (`score.mjs`):
- **Real issues caught and missed.** A finding counts when it is in the right file and within 8 lines of the bug, or in the right file and names the right kind of problem.
- **False alarms.** Findings on clean changes, or that match no known bug and are not listed as acceptable. A subset are **style flags** (things lint or taste should cover).
- **Structured-output reliability.** Share of model runs whose `review.json` parses and contains the findings list, the security field and a coverage object. This decides whether a merge gate can rely on PR-Agent's output.
- **Review coverage.** Share of model runs with no unreviewed or clipped files and no failed chunks.
- **The gate columns.** `GateAgrees` (the production gate said what the answer key expects), `GateError` (unreadable or incomplete output), `FalseBlock` (a clean case that would be blocked) and `MissedBug` (a bug case that would pass). `Planned` counts runs the plan step settled without a model call.
- **Time**, **tokens** (input, output, reasoning), **retries**, and **actual cost**.

Actual cost comes from the difference in the OpenRouter key's own usage counter before and after each run, so reasoning tokens and retries are included. If the counter cannot be read, the run stops.

**The shape of `review.json` has been read from PR-Agent's source, not seen from a real run.** Two independent reviews read PR-Agent v0.51.0 and agree on it: `review` (findings, security text, risk level), `coverage`, `usage`. The first real run confirms it. If it differs, `score.mjs` reports "shape unknown" and the gate reports an error, so nothing passes by accident.

## How to run it (needs approval first)

Nothing below should be done without the Product Lead's approval of the spend.

1. **Sandbox repo.** Create a *private* repo, for example `Phoenix-Innovators/ai-review-eval-sandbox`, and push a full mirror of Grill-ticket to it (`git push --mirror`) so the base commits exist. It needs no secrets and no workflows.
2. **Dedicated OpenRouter key** with its own credit limit of **$5** (the runner refuses a key without a limit of $5 or less). In OpenRouter's privacy settings, turn off providers that train on prompts.
3. **Docker and `gh`** installed and logged in on the machine that runs it. Export `OPENROUTER_API_KEY` in your own terminal. Do not paste the key anywhere else.
4. **Look at the plan first:** `node run-eval.mjs` (dry run, safe). It lists the full set of settings that are forwarded to the container.
5. **First spend: a small slice.** Three models, three cases (one bug, one SQL bug, one clean refactor), worst case about **$1.12**:
   `node run-eval.mjs --execute --sandbox <owner/repo> --models deepseek,glm,sonnet --cases b01,b03,c02 --max-spend 5 --confirm-max-spend 5`
   Open the three `review.json` files and the `meta.json` files. This is also the real confirmation of PR-Agent's output shape, the chmod fix, the model strings and the cost measurement. Fix anything that surprises you before going wider.
6. **The full run.** The same command without `--cases`.
7. **Score:** `node score.mjs --results results/<folder> --detail`

Options: `--models deepseek,glm,sonnet`, `--cases b01,c01` (id prefixes), `--passes low,high`, `--runs 2`, `--keep-prs`.

**What the cap does and does not guarantee.** The runner stops before it starts any run whose *worst-case estimate* would take the total past `--max-spend`, and stops if cost cannot be measured. A model that uses far more reasoning than the estimate allows could still overshoot by one run, which is why the OpenRouter key's own $5 limit is the hard backstop. The optional later runs (the high pass, repeat runs) are never started automatically. Each is a separate command with the same cap.

## Expected spend

The dry run prints a worst-case estimate: highest provider price, a retry on every run, and reasoning headroom.

- **Full set** (16 cases, one run each, low effort): about **$1.02 (DeepSeek), $0.58 (GLM) and $4.12 (Sonnet)**, so **$5.72** for all three. This is above the $5 cap, so the runner would stop before the last runs. (The earlier figure was $5.34 for 14 cases; the two new cases add cost.)
- **First slice** (3 cases, three models): about **$1.12**.
- Real spend should be much lower than the worst case, but it is not measured yet.
- A second run per case, or the high-effort pass, will not fit in $5 for all three models. Run the cheap models fully and trim Sonnet (`--cases`), or raise the key limit after approval.

## How the results pick a model

1. Drop any model whose structured-output reliability or coverage is below about 90%, or whose runs often end in `GateError`. A gate cannot trust it.
2. Among the rest, prefer the highest recall on the seven bug cases with the fewest false alarms and `FalseBlock`s on the clean cases.
3. If two are close, take the cheaper one.
4. Run the winner again at high effort. Keep high only if it clearly catches more.

These cut-offs are starting points to agree on before the run, not results.

## Honest limits

- **Small sample.** 16 cases cannot separate models that differ by a case or two. Treat close results as ties.
- **Seeded bugs are easier than real ones.** Real defects are subtler and sit in larger diffs. Only #109 and #98 are real, and neither has a known blocking bug.
- **Models are not deterministic.** Run each case twice (`--runs 2`) if the budget allows, and look at both.
- **The answer key is mine.** Reasonable findings that are not in it count as false alarms. Read `--detail` output before trusting the totals.
- **Prompt injection is not tested.** A PR can contain text aimed at the reviewer. The gate must not rely on the model alone.
- **Only same-repo, human-authored changes are exercised.** Fork, draft and Dependabot handling is decided by the gate's plan step and is covered by `.github/ai-review/gate.test.mjs`, not by this harness.
- **The gate logic is tested offline, the container is not.** Docker was not available when this was written, so the container flags, the chmod fix and the PR-Agent output shape are confirmed only by the first slice run.
- **The sandbox runs one PR at a time on a cloned repo.** The real workflow runs on GitHub with its own token and permissions, which this does not reproduce.

## Files

- `cases/*/patch.diff`, `cases/*/expected.json`: the 16 cases
- `models.json`: models, prices and reasoning support (the settings and image live in `.github/ai-review/`)
- `gate-offline.mjs`: runs the production gate logic on a case, offline; tests in `gate-offline.test.mjs`
- `run-eval.mjs`: runner (dry run by default); tests in `run-eval.test.mjs`
- `score.mjs`: scorer, with `--selftest`; tests in `score.test.mjs`
- Run all tests: `node --test` in this folder
