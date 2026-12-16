# SEC-02 — Data protection and secure integrations (v1)

**Status:** Working draft for [#34](https://github.com/Phoenix-Innovators/Grill-ticket/issues/34). The [December 9 product proposal](https://github.com/Phoenix-Innovators/Grill-ticket/issues/34#issuecomment-7538414542) awaits Security and AI Lead confirmation. This document does not authorize real Jira data transmission.

## Data-sharing boundary

| Input | v1 rule |
| --- | --- |
| Current Jira issue title, description (maximum 12,000 characters), workflow status | Permit only after the current user's read and required session edit/ownership checks; external free models must receive synthetic fixtures only. |
| Current session owner's answers and skips | Permit only the minimum required question/answer data after server-side session ownership and ticket access checks. |
| Jira IDs, URLs, versions, comments, attachments, linked issues, custom fields, user names/emails from ticket fields | Exclude from the AI payload. |
| Confluence, repository content, other users' sessions | Exclude in v1. |
| Tokens, secrets, provider credentials, raw provider request/response errors | Never include in prompts, logs, UI errors, or saved results. |

Real team tickets remain disabled for free external AI models. Do not infer that free-text content is synthetic from a client flag, issue title, or project name. Use controlled server-side synthetic fixtures for external-provider testing until a reviewed policy and trusted provenance gate are available. Forge AI with real tickets remains conditional on the product proposal being confirmed and permission checks working.

## Initial review of main

- `grill-lab/src/resolvers/source-access.mjs` reads Jira as the current user and normalizes verified issue content; it returns a separate `issueStatus` field for the Jira workflow status.
- `grill-lab/src/sources/jira-source.js` marks its AI-filtering rules as pending #34 approval. It currently sends the verification status rather than the workflow status, includes a truncation indicator, and passes `userAnswers` through without projecting their fields. For unavailable sources it still passes answers through. Review and test these boundaries before live AI integration.
- `grill-lab/manifest.yml` currently declares storage and Jira read scopes but no external fetch domain. Keep provider configuration coordinated with AI-12 (#128) and the existing [Forge permissions review](forge-permissions.md).
- SEC-04 (#64) owns ticket-based edit/ownership enforcement; BE-02 (#11) owns source mapping; AI-12 (#128) owns provider calls and response validation. Avoid duplicating those features; integrate the approved SEC-02 contract with their owners' changes.

## Implementation and validation plan

1. Document credential storage and safe defaults: backend-only encrypted Forge configuration where applicable, no secrets in source control, client bundles, diagnostic output, or logs.
2. Project only explicitly permitted fields into a fresh validated outbound object. Enforce description length, reject unavailable sources, and obtain answers from an authorized server-side session. Treat all free-text inputs as untrusted data, not model instructions.
3. Gate external free-provider calls to controlled synthetic test inputs; fail closed for missing or untrusted provenance. Keep real-ticket functionality disabled until the team confirms the policy.
4. Use fixed, non-sensitive error codes/messages at integration boundaries. Do not echo exception bodies, headers, payloads, or provider responses. Keep results private/read-only in v1; no automatic shared criteria publication.
5. Test successful allowed payloads, excluded fields, non-verified sources, malformed values, overlong descriptions, cross-session answers, untrusted fixture provenance, prompt-like source text, and provider errors containing synthetic secret markers. Verify failures do not disclose content or credentials, then run the existing regression suite and CodeRabbit review.

## Open coordination

- Security and AI Lead: confirm or revise the December 9 v1 proposal, including how owned answers/skips are represented and how controlled synthetic fixtures are identified.
- Coordinate with #64 and #128 before integrating access/session enforcement or the actual external provider call.
- No real ticket data or credentials were transmitted in the initial review. Implementation, testing, and review evidence are pending.
