# AI response formats and validation rules

AI-05 ([#24](https://github.com/Phoenix-Innovators/Grill-ticket/issues/24)) · Follows the [PRD](prd.md) and [user flows](ui-ux-user-flows.md). Approved by @digitalfl0wer (Product Lead). Backend review skipped; changes may follow when it's built.

This defines what the AI sends back and what the backend accepts. The AI proposes; people decide.

## Task profiles

The three profiles come from #24. Their routing rules belong to #22, which is not finished, so this mapping is an assumption.

| `profile` | Used for | `type` values |
| --- | --- | --- |
| `clarification` | Grill session and criteria drafting | `question`, `follow_up`, `criteria_draft` |
| `technical_analysis` | Context Lab steps and code examples | `guidance` |
| `evidence_synthesis` | Summarizing sources, gaps and conflicts | `evidence_summary` |

## Shared envelope

Every response is one JSON object.

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `schemaVersion` | string | Yes | `"1"` |
| `profile` | string | Yes | One of the three profiles |
| `type` | string | Yes | Must be allowed for the profile |
| `statements` | array of Statement | Yes | May be empty |
| `sources` | array of Source | Yes | May be empty |
| `payload` | object | Yes | Depends on `type` |

**Statement**

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `id` | string | Yes | Unique in the response |
| `kind` | string | Yes | `fact`, `conclusion`, `proposal`, `assumption`, `unknown` |
| `text` | string | Yes | Not empty |
| `sourceIds` | array of string | Yes | At least one for `fact` and `conclusion` |

**Source.** The backend supplies the list of sources it actually read. The AI may only point to those `id` values.

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `id` | string | Yes | Must match a supplied source |
| `excerpt` | string | No | Must appear in that source |

The backend adds the title, link, version and coverage (`verified`, `unavailable`, `incomplete`). The AI does not set them.

## Response types

The examples show complete responses.

### `question`

| Payload field | Type | Required |
| --- | --- | --- |
| `action` | `"ask"` or `"offer_draft"` | Yes |
| `question` | string | When `action` is `ask` |
| `why` | string | When `action` is `ask` |
| `clarity` | array of `{area, state}` | Yes |

`area`: `goal`, `behavior`, `dependencies`, `constraints`, `definition_of_done`. Each appears once. `state`: `clear` or `needs_attention`.

```json
{
  "schemaVersion": "1",
  "profile": "clarification",
  "type": "question",
  "statements": [
    { "id": "s1", "kind": "fact", "text": "The ticket asks for a CSV export.", "sourceIds": ["jira-1"] }
  ],
  "sources": [{ "id": "jira-1" }],
  "payload": {
    "action": "ask",
    "question": "Who should be able to run the export?",
    "why": "The ticket does not say, and it changes the permission checks.",
    "clarity": [
      { "area": "goal", "state": "clear" },
      { "area": "behavior", "state": "needs_attention" },
      { "area": "dependencies", "state": "needs_attention" },
      { "area": "constraints", "state": "needs_attention" },
      { "area": "definition_of_done", "state": "needs_attention" }
    ]
  }
}
```

### `follow_up`

A reply about the current question only. It does not count as an answer.

| Payload field | Type | Required |
| --- | --- | --- |
| `reply` | string | Yes |
| `revisedQuestion` | string | No |

```json
{
  "schemaVersion": "1",
  "profile": "clarification",
  "type": "follow_up",
  "statements": [],
  "sources": [],
  "payload": {
    "reply": "By 'run' I mean starting the export, not opening the file.",
    "revisedQuestion": "Who should be able to start an export?"
  }
}
```

### `criteria_draft`

| Payload field | Type | Required |
| --- | --- | --- |
| `criteria` | array of `{id, text, sourceIds}` | Yes, at least one |
| `openDecisions` | array of `{id, text}` | Yes, may be empty |

Skipped questions appear in `openDecisions`, never as answered criteria. There is no approval field: the app sets approval after a person confirms.

```json
{
  "schemaVersion": "1",
  "profile": "clarification",
  "type": "criteria_draft",
  "statements": [
    { "id": "s1", "kind": "assumption", "text": "Exports include only visible columns.", "sourceIds": [] }
  ],
  "sources": [{ "id": "jira-1" }],
  "payload": {
    "criteria": [
      { "id": "c1", "text": "A user with edit access can download the list as a CSV file.", "sourceIds": ["jira-1"] }
    ],
    "openDecisions": [{ "id": "d1", "text": "Maximum number of rows (question skipped)." }]
  }
}
```

### `guidance`

| Payload field | Type | Required |
| --- | --- | --- |
| `criteriaStatus` | `"approved"` or `"not_approved"` | Yes, must match what the backend sent |
| `steps` | array of `{text, kind, sourceIds}` | Yes, at least one |
| `codeExamples` | array of `{language, code, note}` | Yes, may be empty |
| `verification` | array of string | Yes, at least one |

`kind` uses the Statement values. Code examples are proposals and are never run by the app. `verification` lists checks to perform, not results.

```json
{
  "schemaVersion": "1",
  "profile": "technical_analysis",
  "type": "guidance",
  "statements": [
    { "id": "s1", "kind": "unknown", "text": "The current row limit was not found.", "sourceIds": [] }
  ],
  "sources": [{ "id": "code-1" }],
  "payload": {
    "criteriaStatus": "not_approved",
    "steps": [
      { "text": "Add an export action beside the list filters.", "kind": "proposal", "sourceIds": ["code-1"] }
    ],
    "codeExamples": [
      { "language": "javascript", "code": "const csv = rows.map(toCsvLine).join('\\n');", "note": "Example only; toCsvLine is not in the codebase." }
    ],
    "verification": ["Export a list with a comma in a value and open the file."]
  }
}
```

### `evidence_summary`

| Payload field | Type | Required |
| --- | --- | --- |
| `summary` | string | Yes |
| `conflicts` | array of `{text, sourceIds}` (two or more sources) | Yes, may be empty |
| `gaps` | array of string | Yes, may be empty |

```json
{
  "schemaVersion": "1",
  "profile": "evidence_synthesis",
  "type": "evidence_summary",
  "statements": [],
  "sources": [{ "id": "code-1" }, { "id": "page-1" }],
  "payload": {
    "summary": "The code and the team page disagree about who can export.",
    "conflicts": [{ "text": "Code allows all viewers; the page says editors only.", "sourceIds": ["code-1", "page-1"] }],
    "gaps": ["No source states a row limit."]
  }
}
```

## Validation rules

The backend checks every response before it is shown or saved.

[ai-response.schema.json](ai-response.schema.json) (JSON Schema 2020-12) covers the field, type and allowed-value checks. The backend must still check that `sourceIds` match supplied sources, excerpts appear in them, IDs are unique, the profile and type match the request, `criteriaStatus` matches, and sizes are within limits.

**When the app is scaffolded (#7):** move this schema file to the app's AI code folder (expected `src/ai/`) and update this link.

1. It parses as one JSON object, with no extra text.
2. All required fields exist with the right types and allowed values.
3. Unknown fields are rejected, including any approval field.
4. `profile` and `type` match the request.
5. Every `sourceIds` value is listed in `sources`, and every source was supplied for this request.
6. Facts and conclusions have at least one source. Excerpts appear in the source.
7. Text fields are not empty and stay within size limits (Backend sets the limits).
8. Text is displayed as plain content, never run as code or instructions.

A matching source ID does not prove a claim is true. Quality tests (#29) check that.

## When a response is invalid

| Case | Backend does | User sees |
| --- | --- | --- |
| Broken JSON, missing or wrong fields | Reject. Retry only within the limits | "We couldn't create a response. Your work is saved." |
| Source not supplied or excerpt not found | Reject the whole response | Same message |
| Cut-off or incomplete response | Reject | Same message |
| Timeout or unknown outcome | No automatic retry | "We couldn't confirm the result." |
| Source unavailable | Continue with what is available | Guidance labeled partial |

- Say "Your work is saved" only when the save succeeded.
- Rejected output is never saved, shown as verified, or treated as approved.
- Earlier answers, drafts and approved criteria stay unchanged.
- Suggested retry limit: two attempts in total, within spending limits ([D05](implementation-decisions.md)). Owners confirm.

## No bypassing review

- AI output is always a draft or a suggestion.
- No response field can approve, publish or change a Jira ticket.
- Approval is a separate user action, checked by the server for edit access and newer versions.

## To confirm

| Question | Who |
| --- | --- |
| Do the profile-to-type mappings match #22? | AI Lead |
| Are the user messages right? | Product Lead, with #31 |
| Size limits and retry values | Backend |
