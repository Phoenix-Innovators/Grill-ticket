# Evaluation results, 2026-12-06

First full run: 16 cases, 3 models, reasoning effort `low`, one run per case (so a single sample each). Run in the private sandbox repository, against PR-Agent 0.51.0 with the production settings. The raw files are not committed (`results/` is ignored). Total spend: $0.33 counted by the runner, $0.329 reported by OpenRouter for the key.

## Scores

One case (`c01-clean-docs`) is settled by the gate's plan step with no model call, so each model reviewed 15 cases: 7 with planted bugs, 8 clean.

| | DeepSeek V4.1 Flash | GLM 5.3 Flash | Claude Sonnet 5.5 |
| --- | --- | --- | --- |
| Bug cases the gate blocked | 7 of 7 | 7 of 7 | 7 of 7 |
| Clean cases the gate passed | 8 of 8 | 8 of 8 | 8 of 8 |
| Planted bugs found (all individual bugs) | 9 of 12 (75%) | 11 of 12 (92%) | 11 of 12 (92%) |
| Findings outside the answer key | 1 | 0 | 2 (both reasonable, see below) |
| Output readable and complete | 15 of 15 | 15 of 15 | 15 of 15 |
| Total cost, 15 reviews | $0.058 | $0.041 | $0.236 |
| Median cost per review | $0.0016 | $0.0019 | $0.0130 |
| Median / slowest time | 17 s / 71 s | 29 s / 126 s | 15 s / 24 s |
| Output tokens, all reviews | 56,000 | 86,000 | 9,000 |

## What was missed
- DeepSeek missed three secondary bugs: the ticket key read from the client instead of Forge's context (b03), a payload field name mismatch (b04), and a missing external-fetch permission in the manifest (b05).
- GLM missed one: the ticket key from the client (b03).
- Sonnet missed one: the missing external-fetch permission (b05).
- The main planted bug in every case was caught by every model. The gate blocked every bug case either way.

## Findings outside the answer key
- Sonnet, case b01 and b04: "missing edit check" and "the save handler persists nothing and checks no access". Both are real weaknesses in the planted code, so these are useful findings, not noise.
- DeepSeek, case c07 (deletes a file): "broken imports" on the deleted file. Not real (the tests pass after the patch). It was advisory, below the blocking confidence, so the gate passed the case.

## Things the real run confirmed
- The output file has the shape the gate expects: `review`, `usage`, `coverage` at the top level.
- The container writes its output with the `chmod 777` fix. The pinned image runs, and settings reach it.
- `openrouter/<author>/<model>` strings work for all three, and `reasoning_effort=low` was accepted.
- Model output has trailing newlines and text-valued numbers (`confidence: '9'`, file names ending in `\n`). A first scoring run counted correct findings as false alarms because of this. Fixed in the scorer, with a test.
- An unquoted YAML `No` arrives as the boolean `false`. Two reviews did this (DeepSeek on r01, GLM on c04). The gate accepts it.
- A pull request that deletes a file gets that file listed as "not reviewed" by PR-Agent in all three runs. The gate treats deleted files as settled, so it passed these correctly.
- OpenRouter's key usage lags. The first attempt stopped on that. The runner now waits longer, counts a safe upper bound when the figure is late, and reconciles at the end.

## Cost notes
- Per-run costs for neighbouring reviews can be mixed up by the same lag, so trust the totals more than single rows. The key's own total was within 2% of the runner's count.
- The cheap models write many more output tokens (reasoning) than Sonnet, so their price advantage is smaller than the per-token prices suggest: about 4 to 6 times cheaper in total, not 10 to 40 times.
- The cases are small diffs (about 3,000 tokens). The one real, larger pull request (r01, about 10,000 tokens) cost $0.037 on Sonnet.

## Limits of this result
One run per case. Seven bug cases and eight clean ones. Planted bugs are easier than real ones. Models vary from run to run. This rules out nothing and proves nothing; a repeat run (`--runs 3` on the bug cases) would show how stable these numbers are.
