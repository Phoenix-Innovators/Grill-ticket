# Backend operations and contracts

BE-01 ([#10](https://github.com/Phoenix-Innovators/Grill-ticket/issues/10)) · Follows the [PRD](prd.md), [user flows](ui-ux-user-flows.md) and [AI response formats](ai-response-contracts.md). Approved by @digitalfl0wer (Product Lead). Not built or tested yet.

## How the pieces connect

```mermaid
flowchart LR
    UI["Panel screens"] -- invoke --> R["Backend resolvers"]
    R --> S["Jira, Confluence, repository"]
    R --> D[("Storage, to be chosen in #1")]
    R -- queue --> W["Background worker"]
    W --> AI["AI provider"]
    W --> D
    UI -- "check job status" --> R
```

## What Forge allows

| Fact | Effect on the design |
| --- | --- |
| Screens call the backend with `invoke`; the backend registers functions with `resolver.define` ([resolver](https://developer.atlassian.com/platform/forge/runtime-reference/custom-ui-resolver/)) | Each operation below is one function |
| A screen request may run 25 seconds; a queue consumer up to 900 seconds. Screen requests are limited to 500KB, responses to 5MB ([limits](https://developer.atlassian.com/platform/forge/limits-invocation/)) | AI work runs as a background job. Large source content stays on the backend |
| Queued events are delivered at least once and retried ([async events](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/)) | Workers must ignore duplicates and must not repeat a paid AI call with an unknown outcome |
| `asUser()` calls Atlassian as the user; `asApp()` as the app ([requestJira](https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/)) | Use `asUser()` for reads. Never fall back to `asApp()` |

**Source calls to prove in #8**

- Jira ticket: `/rest/api/3/issue/{issueKey}`
- Confluence page: `/wiki/api/v2/pages/{pageId}`
- Repository file, if authorized: GitHub `GET /repos/{owner}/{repo}/contents/{path}?ref={commit}` ([docs](https://docs.github.com/en/rest/repos/contents))
- Edit permission check: Jira's permissions API with `EDIT_ISSUES`. The reference page could not be read while writing this, so confirm the path.

## Rules for every operation

1. The backend takes the user and site from Forge's `context`, never from the screen. Confirm how the ticket ID arrives in `context.extension`.
2. Access is checked on every call, including reads of saved work. If it cannot be confirmed, return nothing private.
3. Drafts, sessions and guidance are private to their owner. Approved criteria are visible to anyone who can view the ticket. In v1 there is no approval, so a finished session and its results stay private to the person who ran it (#64).
4. Input is validated: type, required fields, size and unknown fields.
5. Changes carry a `version`. A stale version returns `CONFLICT` and keeps the user's text on screen.
6. ~~`requestId` is issued by the server (in `panel.open` and each change response). Repeating it returns the first result.~~ *(v2, moved Dec 18, 2026)* In v1, the `version` check in rule 5 stops stale and repeated session changes, and the job rules under [Background jobs](#background-jobs) stop duplicate AI work. Screens may still send `requestId`; v1 doesn't store or check it.
7. No operation lets the AI approve or change a Jira ticket.
8. Save the user's input first, then start the AI job. If the save fails, return `SAVE_FAILED` and do not start the job.

## Shared result and error format

Success:

```json
{"ok": true, "data": {}, "nextRequestId": "req-2"}
```

Failure:

```json
{"ok": false, "error": {"code": "CONFLICT", "message": "Someone saved a newer version.", "retryable": false}}
```

| Code | Meaning | Retry |
| --- | --- | --- |
| `INVALID_INPUT` | Request is missing or has bad fields | After fixing |
| `ACCESS_DENIED` | Access is denied or cannot be confirmed | After access is fixed |
| `NOT_ALLOWED` | User can view but not do this | No |
| `NOT_FOUND` | Missing, expired, or not yours. Same answer for all three | No |
| `CONFLICT` | A newer version exists | After comparing |
| `SOURCE_UNAVAILABLE` | A source could not be read | Yes |
| `AI_LIMIT_REACHED` | Usage or spending limit | Later |
| `AI_FAILED` | AI failed or its output was rejected | If offered |
| `AI_UNCONFIRMED` | Timed out; outcome unknown | No automatic retry |
| `SAVE_FAILED` | Nothing new was saved | Yes |

Messages never include secrets, private text or restricted titles.

## Background jobs

States: `queued`, `running`, `succeeded`, `failed`, `unconfirmed`.

1. Save the job record, then queue it.
2. The worker checks the job, access, limits and deletion marker before calling the AI.
3. It validates the output against [ai-response.schema.json](ai-response.schema.json) and the extra checks, then saves it.
4. The screen calls `job.status` until the job finishes. The app keeps its own job record.
5. A finished job never changes a session's status. A paused session stays paused until `session.start`, and only `session.finish` makes a session `complete`. If the AI answers `offer_draft`, the job succeeds, no question is added, and the session stays active until the user clicks Finish.
6. **No duplicate AI work (v1).** A Grill session job is called a turn.
   - `session.answer` and `session.skip` change the session, so each starts a new turn for the new `version`. The AI always sees every saved answer, including the answer to a revisited question. Repeating the same request carries an old `version` and gets `CONFLICT` before any job starts.
   - `session.start` changes nothing the AI needs, so it reuses a turn when it can. It returns the first of these: a turn that is queued or running; the latest turn that succeeded, if the session has a current question; the latest turn for the current `version`, unless that turn failed. Only if none applies does it start a new turn.
   - A turn's result is applied only if the session isn't `complete` and no newer turn has started for it. Otherwise it is dropped: Finish has closed the session, or the newer turn covers it.
   - `criteria.draft` returns the session's latest draft job, unless that job failed. In v1 results are written only after Finish, and a complete session can't change, so one draft per session is enough. *(v2: drafts before Finish add the session version to the key.)*
   - A job that `failed` can be retried. The retry is a new job with the next attempt number. A job that ended `unconfirmed` is returned as it is, with no retry. Finished jobs are never changed.
   - The unique `jobs.idempotency_key` enforces this: `turn:{sessionId}:{version}:{attempt}` and `draft:{sessionId}:{attempt}`. If two requests race, the second insert fails on the key and returns the job that won.
   - `jobs.request_id` is required by the schema. In v1 the backend fills it with an ID it creates for the call; there is no receipt behind it.

## Operations

Every operation uses the ticket and user from `context`. All can return `ACCESS_DENIED`, `INVALID_INPUT`; changes can also return `SAVE_FAILED`. "Who" is the minimum: `view` or `edit` on the ticket, or the owner of the private work. Grill session operations (all `session.*` and the criteria draft operations) also require edit access, following #64. View-only access may be added later; see the decision below.

### Open and sources

| Operation | Who | Input | Checks | Returns | Main errors |
| --- | --- | --- | --- | --- | --- |
| `panel.open` | view | none | Access, then saved work | session and job summary, approved criteria, canEdit | ACCESS_DENIED |
| `sources.check` | view | none | Each source with the user's own access | source list with status | ACCESS_DENIED |

### Grill session

| Operation | Who | Input | Checks | Returns | Main errors |
| --- | --- | --- | --- | --- | --- |
| `session.start` | edit | requestId | Starts a session, or resumes the existing active or paused one | jobId, sessionId | AI_LIMIT_REACHED |
| `session.get` | owner of the work | sessionId | Access rechecked | status, current question, answered, skipped, clarity, version | NOT_FOUND |
| `session.answer` | owner of the work | sessionId, questionId, answer, version, requestId | Answer not empty, version current | jobId for next question | CONFLICT, INVALID_INPUT |
| `session.skip` | owner of the work | sessionId, questionId, version, requestId | Question stays unresolved | jobId for next question | CONFLICT |
| `session.revisit` | owner of the work | sessionId, questionId, version | Question belongs to session | question and previous answer | NOT_FOUND, CONFLICT |
| `session.followUp` | owner of the work | sessionId, questionId, text, requestId | Does not count as an answer | jobId | AI_LIMIT_REACHED |
| `session.pause` | owner of the work | sessionId, version | Work is kept. `session.start` resumes it | status, version | CONFLICT |
| `session.finish` | owner of the work | sessionId, version | Version current. Open questions become skipped, and nothing can change afterwards. Finishing twice changes nothing. The screen then calls `criteria.draft` for the results | status (`complete`), version | CONFLICT |

### Criteria

| Operation | Who | Input | Checks | Returns | Main errors |
| --- | --- | --- | --- | --- | --- |
| `criteria.draft` | edit, own session | sessionId, requestId | In v1, only for a `complete` session; drafting before Finish is v2. Returns the session's latest draft job, and starts a new one only if there is none or the latest failed (Background jobs, rule 6). Private sources and restricted comments are kept out of shared draft text | jobId | AI_LIMIT_REACHED |
| `criteria.getDraft` | owner of the work | none | Access rechecked | private draft | NOT_FOUND |
| `criteria.saveDraft` | owner of the work | criteria, openDecisions, version | Text not empty, version current | new draft version | CONFLICT, INVALID_INPUT |
| `criteria.approve` | edit | draftVersion, baseApprovedVersion, requestId | Edit access rechecked on the server, no newer approval, exact text and open decisions stored, guidance marked outdated | approved version | NOT_ALLOWED, CONFLICT, SAVE_FAILED |
| `criteria.history` | view | none | Access | approved versions | ACCESS_DENIED |
| `criteria.compare` | view | fromVersion, toVersion | Both are approved versions | differences | NOT_FOUND |

### Context Lab and jobs

| Operation | Who | Input | Checks | Returns | Main errors |
| --- | --- | --- | --- | --- | --- |
| `guidance.request` | view | question (optional), requestId | Works with or without approval | jobId | AI_LIMIT_REACHED |
| `guidance.get` | owner of the work | none | Access first, then freshness | saved guidance and freshness | NOT_FOUND, ACCESS_DENIED |
| `job.status` | owner of the work | jobId | Job belongs to this user and ticket | state, and result or error | NOT_FOUND |

## Sample responses

For building screens without a backend. All data is made up.

`panel.open`

```json
{"ok": true, "data": {"canEdit": true, "session": {"id": "gs-1", "status": "paused", "version": 4}, "approved": {"version": 1}, "guidance": {"freshness": "current"}}, "nextRequestId": "req-2"}
```

`sources.check`

```json
{"ok": true, "data": {"sources": [{"id": "jira-1", "type": "jira_issue", "status": "verified"}, {"id": "code-1", "type": "repo_file", "status": "not_connected"}]}}
```

`session.start`

```json
{"ok": true, "data": {"sessionId": "gs-1", "jobId": "job-1"}, "nextRequestId": "req-2"}
```

`session.get`

```json
{"ok": true, "data": {"id": "gs-1", "status": "active", "version": 4, "question": {"id": "q3", "text": "Who can export?"}, "answered": [{"id": "q1", "answer": "A CSV file"}], "skipped": [{"id": "q2", "text": "Row limit?"}], "clarity": [{"area": "goal", "state": "clear"}]}}
```

`session.answer`

```json
{"ok": true, "data": {"version": 5, "jobId": "job-2"}, "nextRequestId": "req-2"}
```

`session.skip`

```json
{"ok": true, "data": {"version": 5, "jobId": "job-3"}, "nextRequestId": "req-2"}
```

`session.revisit`

```json
{"ok": true, "data": {"version": 6, "question": {"id": "q2", "text": "Row limit?"}, "previousAnswer": null}, "nextRequestId": "req-2"}
```

`session.followUp`

```json
{"ok": true, "data": {"jobId": "job-4"}, "nextRequestId": "req-2"}
```

`session.pause`

```json
{"ok": true, "data": {"status": "paused", "version": 7}, "nextRequestId": "req-2"}
```

`session.finish`

```json
{"ok": true, "data": {"status": "complete", "version": 8}}
```

`criteria.draft`

```json
{"ok": true, "data": {"jobId": "job-5"}, "nextRequestId": "req-2"}
```

`criteria.getDraft`

```json
{"ok": true, "data": {"version": 1, "criteria": [{"id": "c1", "text": "Editors can download a CSV."}], "openDecisions": [{"id": "d1", "text": "Row limit"}]}}
```

`criteria.saveDraft`

```json
{"ok": true, "data": {"version": 2}, "nextRequestId": "req-2"}
```

`criteria.approve`

```json
{"ok": true, "data": {"approvedVersion": 2, "approvedBy": "account-1", "approvedAt": "2026-12-03T12:00:00Z"}, "nextRequestId": "req-2"}
```

`criteria.history`

```json
{"ok": true, "data": {"versions":[{"version":2,"approvedBy":"account-1","criteria":[{"id":"c1","text":"Editors can download a CSV."}],"openDecisions":[{"id":"d1","text":"Row limit"}]},{"version":1,"approvedBy":"account-1","criteria":[{"id":"c1","text":"Users can download."}],"openDecisions":[]}]}}
```

`criteria.compare`

```json
{"ok": true, "data": {"added": [], "removed": [], "changed": [{"id": "c1", "from": "Users can download.", "to": "Editors can download a CSV."}]}}
```

`guidance.request`

```json
{"ok": true, "data": {"jobId": "job-6"}, "nextRequestId": "req-2"}
```

`guidance.get`

```json
{"ok": true, "data": {"freshness": "outdated", "criteriaStatus": "approved", "response": {"type": "guidance"}, "sources": [{"id": "code-1", "status": "verified"}]}}
```

`job.status`

```json
{"ok": true, "data": {"jobId": "job-1", "state": "succeeded", "result": {"type": "question"}}}
```

Failure samples

```json
{"ok": false, "error": {"code": "ACCESS_DENIED", "message": "We couldn't confirm your access.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "NOT_ALLOWED", "message": "You need edit access to approve.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "INVALID_INPUT", "message": "Enter an answer.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "NOT_FOUND", "message": "This saved work isn't available.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "SOURCE_UNAVAILABLE", "message": "A source couldn't be read.", "retryable": true}}
```

```json
{"ok": false, "error": {"code": "AI_FAILED", "message": "We couldn't create a response.", "retryable": true}}
```

```json
{"ok": false, "error": {"code": "AI_UNCONFIRMED", "message": "We couldn't confirm the result.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "AI_LIMIT_REACHED", "message": "The AI limit has been reached.", "retryable": false}}
```

```json
{"ok": false, "error": {"code": "SAVE_FAILED", "message": "Your change wasn't saved.", "retryable": true}}
```

## What the backend needs saved

Storage is not chosen here (#1, gap G05). Whatever is chosen must hold these.

| Record | Holds | Visible to | Needs |
| --- | --- | --- | --- |
| Grill session | Status (`active`, `paused`, `complete`), questions, answers, skips, clarity | Owner | Resume, version check |
| Criteria draft | Criteria, open decisions | Owner | Version check |
| Approved criteria | Exact text, open decisions, number, who, when | Ticket viewers | Never overwritten, history, one winner on competing saves |
| Guidance | Response, source versions, criteria version | Owner | Freshness check |
| Source record | ID, type, version, status | Owner | Recheck access before showing titles |
| Job | State, type, error | Owner | Duplicate protection |
| ~~Request ID~~ *(v2)* | Result of the first attempt | Backend only | Safe repeats |
| AI spending | Reserved and actual cost, period | Backend only | Atomic reservation, survives deletion |
| Deletion marker | What was deleted | Backend only | Stops late jobs restoring it |

Retention periods are not decided (gap G11).

## File locations (proposed)

The app is not set up yet (#7). Suggested: `src/resolvers/`, `src/ai/`, `src/storage/`, `src/auth/`, `src/permissions/`.

## Still open

| Question | Who or where |
| --- | --- |
| Storage choice | #1 |
| App layout and ticket ID in `context` | #7 |
| Real source access, including repository | #8 |
| Can view-only users open the panel? | #32 |
| Size limits, retries, job deadline | Backend, DevOps |
| Does a user need a delete action for their own work? | #78, gap G11 |

## Decision: Grill sessions need edit access

Decided by @digitalfl0wer (Product Lead), matching #64: edit access only for now. View-only access can be added in the future.

| If view-only access is added later | |
| --- | --- |
| Pro | Testers, stakeholders and new teammates can find gaps or learn the ticket |
| Pro | Editors may get useful questions they had not considered |
| Con | More paid AI calls |
| Con | They cannot approve, so their draft goes nowhere unless they pass it on |
| Con | More private records to store and protect |
| Con | Changes #64 and needs more permission tests |

Until then: viewers use Context Lab (already allowed) and send suggestions to an editor as a ticket comment.

## Review

#10 asks for Frontend, AI Lead, Database Management, DevOps and Security review. These were skipped; the Product Lead approved the document. Changes may follow when the app is built.
