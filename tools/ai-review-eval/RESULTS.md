# Evaluation results, 2026-12-06

First full run: 16 cases, 3 models, reasoning effort `low`, one run per case (a single sample each). Run in the private sandbox repository against PR-Agent 0.51.0 with the production settings. Raw files are not committed (`results/` is ignored). Spend: $0.335 counted by the runner, $0.329 reported by OpenRouter for the key.

**Correction.** An earlier version of this file said GLM matched Sonnet (11 of 12) and DeepSeek got 9. Re-reading the raw review text showed the scorer was wrong in both directions: it credited GLM for a permission bug it never described, and it marked DeepSeek as missing a bug it described inside another finding. The scorer now credits a bug only when the review states it (`mention_any` in each answer key), with a test. The numbers below are the corrected ones, checked by hand against the raw text.

## Scores

One case (`c01-clean-docs`) is settled by the gate's plan step with no model call, so each model reviewed 15 cases: 7 with planted bugs (12 individual bugs), 8 clean.

| | DeepSeek V4.1 Flash | GLM 5.3 Flash | Claude Sonnet 5.5 |
| --- | --- | --- | --- |
| Bug cases the gate blocked | 7 of 7 | 7 of 7 | 7 of 7 |
| Clean cases the gate passed | 8 of 8 | 8 of 8 | 8 of 8 |
| Individual planted bugs found | 10 of 12 | 10 of 12 | **11 of 12** |
| Missing access check on `session.list` (authorization) | missed | missed | **found** |
| Missing external-fetch permission in the manifest | missed | missed | missed |
| Findings outside the answer key | 1 (wrong) | 1 (real) | 2 (both real) |
| Output readable and complete | 15 of 15 | 15 of 15 | 15 of 15 |
| Total cost, 15 reviews (measured) | $0.058 | $0.041 | $0.236 |
| Median cost per review | $0.0016 | $0.0019 | $0.0130 |
| Median / slowest review | 17 s / 71 s | 29 s / 126 s | 15 s / 24 s |
| Output tokens, all reviews | 56,000 | 86,000 | 9,000 |

## What was missed
- **Authorization (b03):** the resolver takes the ticket key from the client and never checks that the user may see that ticket. DeepSeek and GLM described the client-supplied key only as a way to inject SQL. Sonnet also reported the missing access check ("never checks on the server that the current user can view that Jira issue"). Authorization is a top priority for this app.
- **Forge permission (b05):** all three missed that the manifest has no external-fetch permission for the new call to openrouter.ai.
- Everything else was found by all three: the `asApp()` bypass, the broad Forge scope, SQL injection, the invoke-name and payload mismatches, the hard-coded and logged key, private text in logs and errors, and the AI approving its own work.

## Findings outside the answer key
- Sonnet, b04: "the save handler persists nothing and checks no access" and "no catch on the invoke". Real weaknesses in the planted code.
- GLM, b04: "false save success". The same real weakness.
- DeepSeek, c07 (deletes a file): "broken imports". Not real: the tests pass after the patch. It was advisory (confidence 6), so the gate still passed the case.

## Things the real run confirmed
- The output file has the shape the gate expects: `review`, `usage`, `coverage` at the top level.
- The container writes its output with the `chmod 777` fix. The pinned image runs, and settings reach it.
- `openrouter/<author>/<model>` strings work for all three, and `reasoning_effort=low` was accepted without error. It is not confirmed that it reduces reasoning: the cheap models still wrote 6 to 9 times more output tokens than Sonnet.
- Model output has trailing newlines and text-valued numbers (`confidence: '9'`, file names ending in `\n`). The scorer now trims and parses them. The gate already did.
- An unquoted YAML `No` arrives as the boolean `false` (DeepSeek on r01, GLM on c04). The gate accepts it.
- A pull request that deletes a file gets that file listed as "not reviewed" by PR-Agent in all three runs. The gate treats deleted files as settled, so it passed these correctly.
- OpenRouter's key usage lags. The first attempt stopped on that. The runner now waits longer, counts a safe upper bound when the figure is late, and compares with the key's real total at the end.
- The slow GLM and DeepSeek reviews had no retries or timeouts in their logs. They were simply slow.

## Cost notes
- Sonnet's price is fixed ($2 / $10 per million tokens), and its measured total matches its token counts to 0.4%. The cheap models' cost depends on which provider OpenRouter picks, and each can be sold at a 10 times difference in price. For the same tokens, the cost could have been anywhere from $0.014 to $0.162 (DeepSeek) or $0.009 to $0.133 (GLM). They measured $0.058 and $0.041. So Sonnet was 4 to 6 times dearer here, but the true ratio could be 1.5 to 27 times.
- Costs of neighbouring runs can be mixed up by the usage lag (for example DeepSeek's r02), so trust totals more than single rows.
- The cases are small (about 3,000 tokens in). The one larger real pull request (r01, about 10,000 tokens) cost $0.037 on Sonnet. At that size a $5 key buys about 134 reviews.

## Limits of this result
One run per case. Seven bug cases and eight clean ones. Planted bugs are easier than real ones. Models vary between runs, and one authorization miss is a single observation. It rules a lot out and proves little. A repeat run (`--runs 3` on the bug cases, about 35 cents) would show how stable it is, and in particular whether GLM and DeepSeek reliably miss the access-check bug.
