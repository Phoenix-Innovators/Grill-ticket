# SEC-02 — Data protection and secure integrations (v1)

**Status:** Implementation boundary for [#34](https://github.com/Phoenix-Innovators/Grill-ticket/issues/34). The [December 9 product proposal](https://github.com/Phoenix-Innovators/Grill-ticket/issues/34#issuecomment-7538414542) awaits Security and AI Lead confirmation. This document does not authorize real Jira data transmission.

## Data-sharing boundary

| Input | v1 rule |
| --- | --- |
| Current Jira issue title, description (maximum 12,000 characters), workflow status | Permit only after the current user's read and required session edit/ownership checks; external free models must receive synthetic fixtures only. |
| Current session owner's answers and skips | Permit only the minimum required question/answer data after server-side session ownership and ticket access checks. |
| Jira IDs, URLs, versions, comments, attachments, linked issues, custom fields, user names/emails from ticket fields | Exclude from the AI payload. |
| Confluence, repository content, other users' sessions | Exclude in v1. |
| Tokens, secrets, provider credentials, raw provider request/response errors | Never include in prompts, logs, UI errors, or saved results. |

Real team tickets remain disabled for free external AI models. Do not infer that free-text content is synthetic from a client flag, issue title, or project name. Use controlled server-side synthetic fixtures for external-provider testing until a reviewed policy and trusted provenance gate are available. Forge AI with real tickets remains conditional on the product proposal being confirmed and permission checks working.

## Credentials

Jira reads use Forge `asUser()` on every request. Do not provision a Jira API token.
For approved synthetic OpenRouter tests, run `forge variables set --encrypt -e michael`
from grill-lab and enter OPENROUTER_API_KEY and its value at the prompts.
Keep the value out of shell history, manifest substitutions, frontend code, test
fixtures and GitHub comments. [Forge variables](https://developer.atlassian.com/platform/forge/cli-reference/variables-set/)
are environment-specific and require redeployment to that environment after changes.
Restrict contributor access. Revoke exposed credentials at the provider, replace
the encrypted value and redeploy before resuming testing. Encryption at rest
still leaves plaintext accessible to backend code at runtime.

## Backend contract

- #11 supplies the normalized result of a fresh Jira read in the current Forge context. Only verified jira_issue records qualify. The status sent to AI comes from issueStatus.
- The internal filterForAI(record, access, session) projection checks a trusted #64 decision containing accountId, siteId, sourceId (normalized Jira record ID), canEdit and, for existing sessions, sessionId. Derive these from backend checks. Never pass client claims. Load the session and question rows together under that owner, installation and ticket. The adapter must bind sessionId and ownerAccountId on each question from that scoped join. Missing or conflicting bindings fail closed.
- Answers carry question text, state and answer. Skips omit answer. Unanswered rows contribute nothing. This proposed shape requires AI Lead confirmation. Keep citation IDs local. Field filtering cannot identify secrets or personal information inside arbitrary prose. Never send the projection of a real record to a provider under this policy.
- The only provider-facing helper is src/ai/synthetic-ai.js. checkSyntheticAI accepts only a trusted backend adapter from #128. It constructs fixed data internally, separates system instructions from JSON and passes authorization separately. The adapter must use a reviewed fixed destination, reject redirects, validate the reply against the [AI contracts](ai-response-contracts.md) and return true only on success. The helper discards responses and exceptions. No network adapter, public resolver, new permissions or egress are enabled here. See [Forge permissions](forge-permissions.md).
- Keep diagnostics to fixed messages, counts and locally defined migration names. Never log headers, prompts, provider bodies or raw exceptions. Migration retries also store and throw a fixed failure. Results remain read-only suggestions with no shared publication.

## Verification

December 15, 2026, Node 24.20.0 in grill-lab. All 102 tests passed with npm test.
Coverage includes field exclusion, 11,999/12,000/12,001 character descriptions,
access failures, mixed sessions, malformed answers, literal prompt-like text,
fixture substitution, missing credentials and sensitive adapter errors and UI error redaction.
npm run lint, forge lint -e michael and git diff --check passed.
npm audit reported 11 moderate, 8 high and zero critical findings in the
unchanged dependency tree. No deployment, live AI call or shared environment change.
Security and AI Lead confirmation and #64 integration remain prerequisites for
any real-ticket rollout. Free external models remain synthetic-only.
