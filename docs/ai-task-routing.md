# AI task profiles and routing

AI-02 ([#22](https://github.com/Phoenix-Innovators/Grill-ticket/issues/22)) · Epic [#72](https://github.com/Phoenix-Innovators/Grill-ticket/issues/72) · Follows the [PRD](prd.md), [user flows](ui-ux-user-flows.md), [AI response formats](ai-response-contracts.md), and [backend operations](backend-interfaces.md).

Proposed for review by @M857pixel (Backend) and @digitalfl0wer (Product). Model ids stay empty until [AI-01](https://github.com/Phoenix-Innovators/Grill-ticket/issues/20). This document is the routing decision. Response shapes stay in the response-format doc.

The backend chooses one profile for each AI job. The screen sends an operation. The backend sets the profile, the expected response type, and the model. One user action starts at most two paid calls (if retry is necessary).

## The three profiles

Profiles are stable ids. Prompts can change later. The route cannot.

| `profile` | Responsibility | Response `type` | Where it runs |
| --- | --- | --- | --- |
| `clarification` | Find what is still unclear, ask one useful question, reply about that question, or draft acceptance criteria | `question`, `follow_up`, `criteria_draft` | Grill My Ticket |
| `technical_analysis` | Explain how to do the work: steps, examples, and checks, with uncertainty labeled | `guidance` | Context Lab |
| `evidence_synthesis` | Say what the permitted sources agree on, where they conflict, and what they leave open | `evidence_summary` | Source review, from either tab |

People approve shared criteria. Every profile returns a draft or a suggestion. A response has no approval field.

### Clarification

Clarification helps the user decide what the ticket is asking for. It looks at the goal, intended behavior, dependencies, constraints, and definition of done, and it says which of those are clear.

It challenges a likely gap, duplicate, dependency, or stronger alternative, and it explains why that matters. It asks one question at a time. The user can skip, revisit, pause, end, or draft at any moment. Skipping stays unresolved. A follow-up explains or rewords the current question and leaves the answer empty.

When a useful draft is possible, the profile offers that draft and waits for the user. The user can also draft while questions remain. Skipped questions become open decisions on the draft. The session stays open until the user pauses or ends it.

Clarification leaves implementation steps, code examples, and source-only summaries to the other profiles.

### Technical analysis

Technical analysis helps the user decide how to do the work. It returns concise steps, proposed code or examples, and checks the user can perform. Code examples are proposals. The app does not run them.

It runs when criteria are approved and when they are not. Unapproved criteria come back as `criteriaStatus: "not_approved"`, and the guidance stays provisional. Missing secondary sources produce a partial guide that names the gap. A conflict between sources is stated in `statements`. Existing code is evidence of what the product does today. It becomes a requirement only when the user says so.

### Evidence synthesis

Evidence synthesis compares the sources the backend actually read. It returns a short summary, conflicts that cite two or more sources, and gaps. An empty conflict list and an empty gap list are a valid summary when the sources agree and cover the question.

It separates source facts from this user's Grill answers. It does not choose a winner, ask the next Grill question, draft criteria, or propose code. Either of the other profiles reports a conflict inside its own response when the user asked for a question or for steps. That report does not start a second call.

## How a job is routed

```mermaid
flowchart TD
    A["User action on one tab"] --> B{"Does this operation call the AI?"}
    B -- No --> C["Read or save only"]
    B -- Yes --> D{"Ticket readable, input valid, budget open, model configured?"}
    D -- No --> E["Stop before any paid call"]
    D -- Yes --> F{"Which operation?"}
    F -- "Grill question, follow-up, or draft" --> G["clarification"]
    F -- "Context Lab guidance" --> H["technical_analysis"]
    F -- "Source review" --> I["evidence_synthesis"]
    G --> J["One call, one expected type"]
    H --> J
    I --> J
```

The router is ordinary backend code. A model does not choose the profile. The worker reads the profile from the job record and builds only that profile's input.

The Status column is the waiting mark. "In the contracts" means the operation and the profile already appear in the backend operations or the response formats. "Proposed" means this document is asking Backend or Product to confirm that row before it is treated as decided.

| Workflow step | Operation | Paid call | `profile` | Expected `type` | Job `type` | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Open the panel | `panel.open` | No | — | — | — | In the contracts |
| List source coverage | `sources.check` | No | — | — | — | In the contracts |
| Load a session, draft, approval, or guidance | `session.get`, `criteria.getDraft`, `criteria.history`, `criteria.compare`, `guidance.get` | No | — | — | — | In the contracts |
| Revisit a saved question | `session.revisit` | No | — | — | — | In the contracts |
| Pause or end a Grill session | `session.pause` | No | — | — | — | In the contracts |
| Edit or approve criteria | `criteria.saveDraft`, `criteria.approve` | No | — | — | — | In the contracts |
| Poll a job | `job.status` | No | — | — | — | In the contracts |
| Start a Grill session that has no question waiting | `session.start` | Yes | `clarification` | `question` | `session_start` | In the contracts |
| Resume a session that already has a question | `session.start` | No | — | — | — | Proposed — Backend. The `session.start` sample always returns a `jobId`. |
| Answer or skip | `session.answer`, `session.skip` | Yes | `clarification` | `question` | `next_question` | In the contracts |
| Follow up on the current question | `session.followUp` | Yes | `clarification` | `follow_up` | `follow_up` | Route is in the contracts. Job type `follow_up` is proposed — Backend and Database. |
| Draft criteria, including an accepted offer to draft | `criteria.draft` | Yes | `clarification` | `criteria_draft` | `draft` | In the contracts |
| Get guidance, ask for more detail, follow up, or request a fresh review | `guidance.request` with `mode` omitted or `"guidance"` | Yes | `technical_analysis` | `guidance` | `guidance` | Route is in the contracts. The `mode` field is proposed — Backend. |
| Review what the sources say | `guidance.request` with `mode: "evidence"` | Yes | `evidence_synthesis` | `evidence_summary` | `evidence_review` | Proposed — Product and Backend. No current screen sends this. |

`session.answer` and `session.skip` always expect `type: "question"`. The payload's `action` is `"ask"` or `"offer_draft"`. Offering a draft is a successful clarification result. The criteria draft itself waits for `criteria.draft`.

There is no fixed number of questions. The profile offers a draft when the ticket, the answers, and the sources are enough to write useful criteria, and it asks again when a gap would change the criteria. The user can draft or stop earlier. Release check J04 still describes a five-question cap. The [PRD](prd.md) is the product rule. Product confirms that check before Backend encodes a cap.

### Grill My Ticket and Context Lab

The two tabs share the ticket, the permitted sources, and the approved criteria. They do not share a running job.

- A job keeps the profile it started with. Changing tabs leaves that job alone.
- The next click routes from its own operation.
- Either tab can run first. Context Lab runs with `criteriaStatus: "not_approved"` when nothing is approved.
- Approving criteria does not start a guidance job. The backend marks saved guidance outdated. A fresh review is a new `technical_analysis` job when the user asks for one.
- Grill session operations keep the edit-access rule from the backend contract. Context Lab guidance stays available to a user who can view the ticket. A source review uses the same view access as guidance.

The same user's Grill answers and skips may be included in that user's Context Lab job and source review, because those results stay private to the owner. Another user's session is never an input. A `criteria_draft` packet includes an answer only after the author selects it to share ([D02](implementation-decisions.md)). Restricted comments and source text that ticket viewers must not see stay out of that packet as well. The confirm step shows the exact words before anything is shared with ticket viewers. That preview runs after the model returns, so Backend applies the selection when it builds the packet.

### Source review

`mode` is allowed only on `guidance.request`.

| `mode` | Profile | Expected type | Status |
| --- | --- | --- | --- |
| omitted or `"guidance"` | `technical_analysis` | `guidance` | Omitted `mode` matches today's `guidance.request`. Naming the default `"guidance"` is part of the proposal. |
| `"evidence"` | `evidence_synthesis` | `evidence_summary` | Proposed — Product and Backend |

Any other value, or `mode` on a Grill operation, is `INVALID_INPUT`. No job is created.

Current screens send Get guidance, follow-up, and fresh review without `mode`, so they stay on technical analysis. "Review sources" is the proposed control that sends `mode: "evidence"`. It can sit on either tab. It is not a third product. Product confirms whether the MVP panel includes it. Backend can implement the branch before the button exists. Until the button exists, no current click selects evidence synthesis.

A conflict found during a question or a guidance job stays in that job:

| Active profile | What the response does |
| --- | --- |
| `clarification` | Asks which behavior the user wants. Statements cite the sources on each side. |
| `technical_analysis` | States the conflict, marks disputed steps as proposals, and keeps `criteriaStatus` equal to the value the backend sent. |
| `evidence_synthesis` | Lists the conflict under `payload.conflicts` with two or more source ids. |

### What the client is allowed to send

The client sends the operation fields already listed in the backend contract, plus optional `mode` on `guidance.request`. A request that includes `profile`, `model`, or `provider` is `INVALID_INPUT`. The worker copies `profile`, `expectedType`, and `mode` onto the job in `input_ref_json` when the job is created.

The [job type list](db/schema.md) currently has `session_start`, `next_question`, `draft`, `guidance`, and `other`. This design adds `follow_up` and `evidence_review` so those routes stay distinct. Backend and Database confirm that enum change. `other` is not a stand-in for them.

## Inputs

The worker builds one packet after access, deletion, and budget checks pass. The model sees that packet and the profile instruction. It does not see other users' private work, raw credentials, or sources the user cannot read. Unavailable sources are named by id and status, without their content.

| Field | Question or follow-up | Criteria draft | Technical analysis | Evidence synthesis |
| --- | --- | --- | --- | --- |
| Ticket fields this user can read | Yes | Yes, in wording that is safe to show a ticket viewer | Yes | Yes |
| Permitted source text, with the ids the model may cite | Yes | Restricted and private source text left out | Yes | Yes |
| This user's questions, answers, skips, and clarity | Yes | Only answers the author selects to share. Skips become open decisions | Yes | Yes, kept separate from source facts |
| Approved criteria, version, and `criteriaStatus` | Yes | Current draft context | Yes. `not_approved` when none exist | Yes |
| Latest user text | The answer, the skip, or the follow-up | None | The optional question | The optional question |
| Previous guidance | No | No | Yes, labeled as an earlier draft | No |

Backend sets the size limits. Input over the limit is `INVALID_INPUT` and does not start a call. Prompt wording is a later AI change. It has to request the expected `type` and the source rules in the response contract.

## Outputs

A successful call returns one JSON object. `schemaVersion` is `"1"`. `profile` and `type` match the job. Field rules and examples are in [AI response formats](ai-response-contracts.md). The backend validates with [ai-response.schema.json](ai-response.schema.json) and the extra source checks before anything is shown or saved.

| Profile | The user gets |
| --- | --- |
| `clarification` / `question` | One question and why it matters, or an offer to draft. Clarity marks each area `clear` or `needs_attention`. |
| `clarification` / `follow_up` | A reply about the current question, and a revised question when the wording should change. The question stays unanswered. |
| `clarification` / `criteria_draft` | At least one criterion, plus open decisions. Skips are open decisions. |
| `technical_analysis` / `guidance` | At least one step, zero or more code examples, and at least one verification check. `criteriaStatus` matches the request. |
| `evidence_synthesis` / `evidence_summary` | A summary, conflicts, and gaps. Conflicts and gaps may be empty. |

Facts and conclusions cite supplied source ids. Assumptions and unknowns stay visible. The screen renders text as plain content.

## Stop, ask, or fail

### Stop before a paid call

| Situation | Result |
| --- | --- |
| Ticket access cannot be confirmed | `ACCESS_DENIED`. Saved private work stays hidden. |
| Grill operation from a user who cannot edit the ticket | `NOT_ALLOWED`. |
| Empty answer, unknown `mode`, or a client-sent profile or model | `INVALID_INPUT`. |
| The user action could not be saved | `SAVE_FAILED`. The job is not queued. |
| Spending or usage limit is already reached | `AI_LIMIT_REACHED`. |
| The profile has no configured model | Job fails closed. The user sees the existing AI failure message. Internal reason `MODEL_NOT_CONFIGURED`. |
| The ticket itself cannot be read | No call. A missing Confluence page or repository file is a different case: the job may continue and the result is partial. |
| No permitted source text and the operation is a source review | No call. `SOURCE_UNAVAILABLE`. |
| This `requestId` already finished | Return the first result. |
| This job is already queued or running | Do not start another call. |
| A deletion marker is set | Do not call, and do not write the deleted work back. |
| Resume finds a question already waiting | Return the saved question. No job. |

Opening the panel, checking sources, pausing, revisiting, saving a draft, and approving never select a profile.

### Ask for more, as a successful response

| Situation | Response |
| --- | --- |
| A gap would change the criteria | `question` with `action: "ask"`. One question. |
| The user asks about the current question | `follow_up`. The answer stays empty. |
| Enough is known to draft, or the user is ready for a next step inside the Grill session | `question` with `action: "offer_draft"`. |
| The user asked to draft while gaps remain | `criteria_draft`. Remaining gaps are `openDecisions`. |
| Criteria are not approved | `guidance` with `criteriaStatus: "not_approved"`. |
| A secondary source is missing or incomplete | The same profile continues. The gap is an `unknown` or a `gaps` entry. The backend marks coverage partial. |
| Sources disagree | The active profile reports the conflict, as in the table above, and waits for the user. |
| The sources do not mention something | Evidence synthesis lists a gap. It does not fill the gap with a guess presented as a fact. |

A thin ticket is still a valid clarification job. The first question can ask for the goal.

### Fail the call

Use the cases in [When a response is invalid](ai-response-contracts.md#when-a-response-is-invalid). Routing adds these:

| Situation | What happens |
| --- | --- |
| The body is not the requested profile and type | Reject the whole response. `AI_FAILED`. |
| A cited source was not supplied, or an excerpt is not in that source | Reject the whole response. `AI_FAILED`. |
| The model returns an approval, a Jira edit, or any unknown field | Reject the whole response. `AI_FAILED`. |
| The provider returns a known failure or an empty body | `AI_FAILED`. A retry is allowed only inside the limits below. |
| The call times out or the outcome is unknown | `AI_UNCONFIRMED`. No automatic retry. |
| A retry would switch profile or expected type | Do not retry. `AI_FAILED`. |

Rejected output is not saved and is not shown as verified. Answers, drafts, and approvals already stored stay as they were. Say that work was saved only when that save succeeded.

Suggested limits from [D05](implementation-decisions.md), still for the owners to confirm: two attempts in total, ninety seconds for one call, two minutes for the job. A second attempt requires a known failure of the first, remaining budget, and remaining time. The second attempt uses the same profile and expected type. It may use that profile's fallback model.

## Model configuration

Each profile has its own model settings. The client cannot override them. AI-01 fills the ids. An empty model means paid calls for that profile stay off, which matches D05 until a budget owner and limits exist.

| Setting | Meaning |
| --- | --- |
| `provider` | Approved provider for this profile. |
| `model` | Model id the worker calls. |
| `fallbackModel` | Optional second model for this same profile. Empty means no fallback. |
| `maxOutputTokens` | Output cap for this profile. Backend sets it with the response size limits. |

```json
{
  "clarification": { "provider": "", "model": "", "fallbackModel": "", "maxOutputTokens": null },
  "technical_analysis": { "provider": "", "model": "", "fallbackModel": "", "maxOutputTokens": null },
  "evidence_synthesis": { "provider": "", "model": "", "fallbackModel": "", "maxOutputTokens": null }
}
```

The worker reads this when the job starts and stores `provider` and `model` on the spending record. `input_ref_json.profile` is the profile, so cost can be totaled per profile through `job_id`. A config change does not retarget a job that has already been queued.

Quality is judged per profile ([AI-08](https://github.com/Phoenix-Innovators/Grill-ticket/issues/30)): six examples for questions and criteria, six for technical analysis, and six for evidence. A model approved for one profile is not automatically approved for the others.

## What Backend implements

1. Save the user's action, then create the job.
2. Set `type`, `profile`, and `expectedType` from the routing table. Store them on the job.
3. On the worker, re-check access, the deletion marker, the budget, and that the model id is still configured.
4. Build the input columns for that profile only.
5. Reserve the maximum cost for the chosen model, then call it.
6. Accept the response only when it validates and its `profile` and `type` equal the job.
7. On a known failure, one more attempt may use `fallbackModel` for that same profile. An unknown outcome stays `unconfirmed`.

`panel.open` continues to return saved work and a new `requestId`. It does not select a profile.

## Review

| Question | Owner |
| --- | --- |
| Is `mode` on `guidance.request` the right switch, or should source review be its own operation? | Backend (@M857pixel) |
| Add job types `follow_up` and `evidence_review` to the schema? | Backend and Database |
| Does the MVP panel include "Review sources", or does that control wait? | Product (@digitalfl0wer) |
| May this user's Grill answers be sent into their private Context Lab and source-review jobs? | Product and Security (@rubenaguilardev) |
| Resume with a question already waiting creates no AI job. Confirm that against `session.start`. | Backend |
| Per-profile token caps and the D05 retry numbers | Backend, after AI-01 |
| Retire the five-question cap in release check J04 so it matches the PRD | Product |
| Which provider and model id each profile uses | AI-01, then AI-08 |

Status: proposed. The profile-to-type pairs match the schema already reviewed with the response formats. Backend and Product have not signed this routing doc yet.

No model call was run for this ticket. Paid calls stay off until AI-01 names the models and the spending limits exist.
