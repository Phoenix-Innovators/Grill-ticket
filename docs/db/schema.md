# Grill Lab storage schema (DB-01, proposed)

Status: **Proposed for MVP** (not implemented, not deployed). Owner: Database Management (TBD) with Backend/Security review.

This document defines the proposed Forge SQL schema for Grill Lab. It is based on the PRD, MVP/GAP decisions, backend contract (`docs/backend-interfaces.md`), and DB-01 issue #1 requirements. Forge storage is installation-scoped by default; all records are additionally keyed by `site_id` and access-checked by the app.

## Scope and sources

- Storage requirements: GitHub issue #1 (DB-01) + Backend Lead requirements for #10.
- Product/contract constraints: `docs/prd.md` (FR05/FR07-FR09), `docs/mvp.md` (B01/B06/B08), `docs/gap-review.md` (G05/G08/G11), `docs/implementation-decisions.md` (D02/D04/D06), `docs/backend-interfaces.md`.
- Storage decision: `docs/db/storage-decision.md` (Forge SQL-only MVP recommendation; pending review).
- ER diagram: `docs/db/er-diagram.mmd`.

## Conventions

| Convention | Rule |
| --- | --- |
| Primary keys | UUID string (`uuid`) generated server-side unless noted. |
| Timestamps | UTC ISO-8601 in API; `datetime` in SQL. `created_at` set on insert; `updated_at` set on every mutation. |
| Tenancy | Every row includes `site_id` (Forge install/site context). Never read/write across sites. |
| Ownership | Private records include `owner_account_id` (Atlassian account ID from Forge context, not user input). |
| Ticket scope | `ticket_key` is the Jira issue key/ID resolved from Forge context; canonical form to be confirmed by Backend. |
| Soft delete | User-visible records use `deleted_at` (nullable) plus a `deletion_markers` row. Reads exclude deleted/tombstoned rows. |
| Versioning | Mutable records carry integer `version` (starts at 1). Updates require `WHERE ... AND version = :expected` and affected rows = 1, else `CONFLICT`. |
| JSON columns | Used for flexible payloads (criteria lists, source snapshots, safe errors). App validates shape before write; no secrets/private restricted text. |
| Logical FKs | Forge SQL does not support foreign keys. Relationships are **logical/application-enforced only** (no DB FK constraints/cascades). Mermaid ERD uses field comments like `logical ref: ...`; no physical FK columns are added solely for diagramming. |
| Naming | Proposed SQL table names are snake_case (`grill_sessions`, etc.). ERD entity names are uppercase for Mermaid readability and map 1:1 to these tables. |

## Entity catalog

| Entity | Table (proposed) | Purpose | Privacy | Mutable? |
| --- | --- | --- | --- | --- |
| Grill session | `grill_sessions` | Session state, clarity, resume pointer | Owner-only | Yes (versioned) |
| Grill session question | `grill_session_questions` | Questions, answers, skips, revisit state | Owner-only | Yes (versioned) |
| Criteria draft | `criteria_drafts` | Editable draft criteria/open decisions | Owner-only | Yes (versioned) |
| Approved criteria version | `criteria_approved_versions` | Immutable approved criteria history | Ticket viewers (authorized) | Append-only |
| Guidance record | `guidance_records` | Context Lab response + freshness metadata | Owner-only | Yes (versioned/freshness updates) |
| Source record | `source_records` | Source identity/version/status for checks | Owner-only | Yes (status refresh) |
| Job | `jobs` | Async AI work state and safe errors | Owner-only | Yes (state machine) |
| Request receipt | `request_receipts` | Idempotency/result replay *(v2)* | Backend-only | Write-once/result-finalized |
| AI spending ledger | `ai_spending_ledger` | Reserved/actual AI cost audit | Backend-only | Append/settle (idempotent) |
| AI budget period | `ai_budget_periods` | Per-period reservation/limit counter | Backend-only | Yes (conditional updates) |
| Deletion marker | `deletion_markers` | Tombstone preventing restore/resurrection | Backend-only | Append-only |

### Relationship notes (conceptual, app-enforced)

The Mermaid ERD (`docs/db/er-diagram.mmd`) shows only direct, keyed relationships that are evidenced by actual fields. The following relationships are intentional but **not** drawn as physical/keyed ERD lines:

- `grill_sessions` -> `jobs`: conceptual association by `site_id + ticket_key + owner_account_id` and request flow; `jobs` has no `session_id` column (a job may be session, draft, or guidance related).
- `grill_sessions` -> `source_records`: conceptual owner/ticket association; `source_records` has no `session_id` column and may be refreshed outside a session.
- `jobs` <-> `request_receipts`: `jobs.request_id` is a logical reference to `request_receipts.request_id`, but receipts also cover non-job operations (e.g., approval). Not modeled as a single keyed 1:1 ERD relationship.
- `ai_budget_periods` -> `ai_spending_ledger`: associated by `(site_id, accounting_period)`; no `budget_period_id` stored on ledger rows.
- `deletion_markers` -> target records: polymorphic logical reference (`record_type`, `record_id`) can target any deletable record type (sessions, questions, drafts, guidance, source records, jobs, etc.). Not drawn as direct keyed FK lines.

## Detailed entities

### 1) `grill_sessions`

Stores one Grill session per owner/ticket context (resumable). Backend requires save-before-AI-job and version checks.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| session_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | Install/site scope. |
| ticket_key | string | yes | context | index | Jira ticket key. |
| owner_account_id | string | yes | context | index | Owner-only access key. |
| status | enum string | yes | `active` | | `active`, `paused`, `complete`. Only `session.finish` sets `complete` (see [backend-interfaces.md](../backend-interfaces.md)). |
| current_question_id | uuid | no | null | logical FK | Points to `grill_session_questions.question_id`. |
| clarity_json | json | yes | `{}` | | Areas/states from AI contract; no secrets. |
| version | int | yes | 1 | optimistic lock | Increment on any mutable change. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |
| last_activity_at | datetime | yes | now | index | Resume/expiry decisions. |
| expires_at | datetime | no | null | index | Retention TBD (proposed draft window). |
| deleted_at | datetime | no | null | index | Soft delete/tombstone visibility. |
| deleted_by | string | no | null | | Account/system marker. |
| delete_reason | string | no | null | | `user`, `expiry`, `admin`, `system`. |

Constraints/indexes:
- `PK(session_id)`.
- `INDEX idx_sessions_owner_ticket(site_id, ticket_key, owner_account_id, status)`.
- `INDEX idx_sessions_resume(site_id, owner_account_id, updated_at)`.
- App rule: at most one non-deleted `active`/`paused` resumable session per `(site_id, ticket_key, owner_account_id)` unless product allows multiples (decision pending).

### 2) `grill_session_questions`

Stores question/answer/skip history for a session.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| question_id | uuid | yes | server UUID | PK | Stable question ID used by API. |
| session_id | uuid | yes | - | logical FK/index | Parent session. |
| ordinal | int | yes | - | unique per session | Display/order; immutable after create. |
| question_text | text | yes | - | | AI/user-visible question. |
| why_text | text | no | null | | AI-provided reason for asking the question (`payload.why`); owner-private; persists across reload/resume. Required by application validation for AI-generated `ask` questions (nullable only for non-ask/system rows, if any). |
| state | enum string | yes | `unanswered` | | `unanswered`, `answered`, `skipped`, `revisited`. |
| answer_text | text | no | null | | Owner answer; private. |
| answer_updated_at | datetime | no | null | | UTC timestamp of the most recent saved answer submission or revisit; nullable until answered. |
| skipped_at | datetime | no | null | | Set on skip; kept separate from answer timestamps. |
| version | int | yes | 1 | optimistic lock | Prevents stale answer/skip/revisit overwrite. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |

Constraints/indexes:
- `PK(question_id)`.
- `UNIQUE uq_session_question(session_id, question_id)`.
- `UNIQUE uq_session_ordinal(session_id, ordinal)`.
- `INDEX idx_questions_session_state(session_id, state, ordinal)`.

Note: `why_text` stores the AI `question` payload explanation and must survive reload/resume; `docs/backend-interfaces.md` may need a separate follow-up to expose it in question read responses (out of scope for DB-01 docs).

### 3) `criteria_drafts`

Private editable draft; can be regenerated before/after approval flows.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| draft_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| session_id | uuid | yes | - | logical FK | Source session. |
| owner_account_id | string | yes | context | index | Owner-only. |
| version | int | yes | 1 | optimistic lock | `criteria.saveDraft` conflict check. |
| criteria_json | json | yes | `[]` | | Array of criteria items `{id,text,...}`. |
| open_decisions_json | json | yes | `[]` | | Array of open decisions. |
| source_snapshot_json | json | no | `{}` | | Optional non-private source refs/versions used; no restricted text. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |
| expires_at | datetime | no | null | index | Retention TBD. |
| deleted_at | datetime | no | null | index | |

Constraints/indexes:
- `PK(draft_id)`.
- `INDEX idx_drafts_owner_ticket(site_id, ticket_key, owner_account_id, updated_at)`.
- `INDEX idx_drafts_session(session_id, version)`.

### 4) `criteria_approved_versions`

Immutable, ticket-visible approval history. This is the shared record.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| approved_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| version_num | int | yes | monotonic | unique per ticket | Starts at 1; never reused. |
| draft_id | uuid | yes | - | logical FK | Source draft. |
| draft_version | int | yes | - | | Draft version approved. |
| criteria_json_exact | json | yes | - | | Exact approved criteria text/structure. |
| open_decisions_json | json | yes | `[]` | | Exact open decisions at approval. |
| author_account_id | string | yes | context | | Approver; must have edit access. |
| request_id | uuid | yes | - | unique per ticket | Idempotent approval replay. |
| approved_at | datetime | yes | now | | Business timestamp. |
| created_at | datetime | yes | now | | Insert timestamp. |

Constraints/indexes:
- `PK(approved_id)`.
- `UNIQUE uq_approved_ticket_version(site_id, ticket_key, version_num)`.
- `UNIQUE uq_approved_ticket_request(site_id, ticket_key, request_id)`.
- `INDEX idx_approved_ticket_latest(site_id, ticket_key, version_num DESC)`.
- No UPDATE/DELETE path for content; only append.

### 5) `guidance_records`

Owner-private Context Lab output with freshness/source metadata.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| guidance_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| owner_account_id | string | yes | context | index | Private to owner. |
| criteria_version_num | int | no | null | logical FK | Approved version used, if any. |
| criteria_status | enum string | yes | `none` | | `none`, `draft`, `approved`. |
| response_json | json | yes | - | | AI response payload (validated). |
| source_versions_json | json | yes | `[]` | | Source IDs/types/versions/status used for freshness. |
| freshness | enum string | yes | `unknown` | | `current`, `outdated`, `unknown`. |
| job_id | uuid | yes | - | logical FK | Producing job. |
| version | int | yes | 1 | optimistic lock | For freshness/state updates. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |
| expires_at | datetime | no | null | index | Retention TBD. |
| deleted_at | datetime | no | null | index | |

Constraints/indexes:
- `PK(guidance_id)`.
- `INDEX idx_guidance_owner_ticket(site_id, ticket_key, owner_account_id, updated_at)`.
- `INDEX idx_guidance_freshness(site_id, ticket_key, freshness)`.

### 6) `source_records`

Owner-private source check records; titles/content not stored when restricted.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| source_record_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| owner_account_id | string | yes | context | index | |
| source_id | string | yes | - | unique per owner/ticket | Stable app-level source key. |
| source_type | enum string | yes | - | | `jira_issue`, `confluence_page`, `repo_file`, `other`. |
| source_version_ref | string | no | null | | Commit SHA/page version/issue updated marker. |
| status | enum string | yes | `not_connected` | | `verified`, `missing`, `denied`, `stale`, `not_connected`. |
| last_checked_at | datetime | yes | now | | |
| metadata_json | json | no | `{}` | | Non-restricted metadata only (e.g., repo/path/ref). No secrets. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |
| deleted_at | datetime | no | null | index | |

Constraints/indexes:
- `PK(source_record_id)`.
- `UNIQUE uq_source_owner_ticket(site_id, ticket_key, owner_account_id, source_id)`.
- `INDEX idx_source_status(site_id, ticket_key, owner_account_id, status)`.

### 7) `jobs`

Async job state for AI operations.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| job_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| owner_account_id | string | yes | context | index | |
| type | enum string | yes | - | | `session_start`, `next_question`, `draft`, `guidance`, `other`. |
| state | enum string | yes | `queued` | index | `queued`, `running`, `succeeded`, `failed`, `unconfirmed`. |
| request_id | uuid | yes | - | logical FK/index | Originating request receipt. In v1 (no receipts) the backend creates this ID for the call. |
| idempotency_key | string | yes | - | unique | Prevent duplicate execution/enqueue side effects. Built from the work, not the request: `turn:{sessionId}:{version}:{attempt}`, `draft:{sessionId}:{attempt}` ([backend-interfaces.md](../backend-interfaces.md), Background jobs rule 6). |
| input_ref_json | json | yes | `{}` | | References/validated input metadata; no secrets. |
| result_ref_json | json | no | null | | Result pointer (guidance_id/draft_id/question payload ref). |
| error_code | string | no | null | | Safe code (`AI_FAILED`, etc.). |
| error_message_safe | string | no | null | | No private source text/secrets. |
| attempt_count | int | yes | 0 | | Increment on worker claim/retry (policy-limited). |
| started_at | datetime | no | null | | |
| finished_at | datetime | no | null | | |
| version | int | yes | 1 | optimistic lock | State transition guard. |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |
| expires_at | datetime | no | null | index | Retention TBD. |
| deleted_at | datetime | no | null | index | |

Constraints/indexes:
- `PK(job_id)`.
- `UNIQUE uq_job_idempotency(site_id, idempotency_key)`.
- `INDEX idx_job_owner_ticket(site_id, ticket_key, owner_account_id, created_at DESC)`.
- `INDEX idx_job_state(site_id, state, updated_at)`.
- State transition rule (app-enforced): `queued -> running -> succeeded|failed|unconfirmed`; terminal states are immutable except admin reconciliation metadata.

### 8) `request_receipts`

Backend-only idempotency record. Repeats return the first result.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| request_id | uuid | yes | server-issued | PK | From `panel.open`/mutation responses. |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| owner_account_id | string | yes | context | index | |
| operation | string | yes | - | | e.g. `session.start`, `criteria.approve`. |
| target_type | string | no | null | | `session`, `draft`, `job`, etc. |
| target_id | string | no | null | | Affected record id. |
| request_hash | string | yes | - | | Hash of canonical request payload for conflict detection. |
| status | enum string | yes | `in_progress` | | `in_progress`, `succeeded`, `failed`. |
| result_json | json | no | null | | First successful response payload (safe). |
| error_json | json | no | null | | First terminal error payload (safe). |
| created_at | datetime | yes | now | | |
| completed_at | datetime | no | null | | |
| expires_at | datetime | no | null | index | Retention TBD; must outlive retry window. |

Constraints/indexes:
- `PK(request_id)`.
- `INDEX idx_receipt_owner_op(site_id, ticket_key, owner_account_id, operation, created_at)`.
- Rule: same `request_id` + same payload hash => replay stored result; same `request_id` + different hash => `INVALID_INPUT`/conflict (Backend decision).

### 9) `ai_spending_ledger`

Backend-only cost reservation/settlement record. Must survive user-work deletion.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| spend_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| accounting_period | string | yes | - | index | e.g. `2026-12` or configured period key. |
| ticket_key | string | yes | context | index | |
| job_id | uuid | no | null | logical FK | |
| request_id | uuid | yes | - | logical FK/index | Idempotent charge key. |
| provider | string | yes | - | | Approved provider. |
| model | string | yes | - | | Model id/route. |
| reserved_amount | decimal | yes | 0 | | Max reserved before call. |
| actual_amount | decimal | no | null | | Settled actual; null when unknown. |
| currency_unit | string | yes | `USD`/`credits` | | Decision pending. |
| status | enum string | yes | `reserved` | | `reserved`, `settled`, `released`, `unknown`. |
| settlement_key | string | yes | - | unique | Idempotent settlement/refund key. |
| created_at | datetime | yes | now | | |
| settled_at | datetime | no | null | | |
| retention_until | datetime | yes | policy | index | Must survive user-work deletion. |

Constraints/indexes:
- `PK(spend_id)`.
- `UNIQUE uq_spend_settlement(site_id, settlement_key)`.
- `INDEX idx_spend_period(site_id, accounting_period, status)`.
- `INDEX idx_spend_request(site_id, request_id)`.

### 10) `ai_budget_periods` (supporting)

Budget counter for atomic reservation checks. This supports requirement 8.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| budget_period_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| accounting_period | string | yes | - | unique with site | |
| limit_amount | decimal | yes | - | | Configured by owner/policy. |
| reserved_amount | decimal | yes | 0 | | Current reserved total. |
| settled_amount | decimal | yes | 0 | | Settled total. |
| currency_unit | string | yes | - | | |
| version | int | yes | 1 | optimistic lock | |
| created_at | datetime | yes | now | | |
| updated_at | datetime | yes | now | | |

Constraints/indexes:
- `PK(budget_period_id)`.
- `UNIQUE uq_budget_site_period(site_id, accounting_period)`.
- Reservation uses a single conditional SQL statement: update only when `reserved_amount + :max <= limit_amount`.

### 11) `deletion_markers`

Backend-only tombstones preventing late jobs/restores.

| Field | Type | Req | Default | Unique/Rule | Notes |
| --- | --- | --- | --- | --- | --- |
| marker_id | uuid | yes | server UUID | PK | |
| site_id | string | yes | context | index | |
| ticket_key | string | yes | context | index | |
| owner_account_id | string | no | null | index | Null for ticket-scope marker if ever used. |
| record_type | string | yes | - | index | `session`, `draft`, `guidance`, `job`, `source_record`, etc. |
| record_id | string | yes | - | index | Deleted record id. |
| deletion_reason | enum string | yes | - | | `user`, `expiry`, `admin`, `system`. |
| deleted_by | string | yes | - | | Account or system id. |
| deleted_at | datetime | yes | now | | |
| tombstone_expires_at | datetime | no | null | index | Optional cleanup after retention window. |

Constraints/indexes:
- `PK(marker_id)`.
- `UNIQUE uq_marker_record(site_id, record_type, record_id)`.
- `INDEX idx_marker_lookup(site_id, ticket_key, owner_account_id, record_type)`.

## Backend requirement mapping

| # | Requirement | Entities / fields | Enforcement (proposed) | Verification criteria |
| --- | --- | --- | --- | --- |
| 1 | Grill sessions: status, questions, answers, skips, clarity; owner-only; resumable; version checks. | `grill_sessions`, `grill_session_questions` | Owner filter on every read/write; `status` + `current_question_id` + `last_activity_at` for resume; `version` on session/question updates. | Create session, pause, resume, answer/skip/revisit; stale `version` returns conflict; different owner gets no private data. |
| 2 | Criteria drafts: criteria and open decisions; owner-only; version checks. | `criteria_drafts` | Owner filter; `version` optimistic update; private JSON fields only. | Save draft, edit draft, stale version rejected; owner-only read enforced. |
| 3 | Approved criteria: exact text, open decisions, version number, author, timestamp; ticket-viewer visible; immutable history; conflict-safe approval. | `criteria_approved_versions`, `request_receipts` | Append-only inserts; unique `(site_id,ticket_key,version_num)` and `(site_id,ticket_key,request_id)`; ticket-view auth check on read. | Approve twice with same request => same result; concurrent/stale approval => conflict; history remains immutable and comparable. |
| 4 | Guidance: response, source versions, criteria version; owner-only; freshness checks. | `guidance_records`, `source_records`, `jobs` | Owner filter; store `source_versions_json` and `criteria_version_num`; recompute/set `freshness` on access/change. | Guidance saved with source/criteria refs; owner-only read; stale source/criteria marks `outdated` or `unknown`. |
| 5 | Source records: ID, type, version, status; owner-only; auth rechecked before displaying titles. | `source_records` | Store IDs/type/version/status only; no restricted title/content; UI title resolved after live auth check. | Source status persists; denied/missing source has no leaked title; recheck changes visibility. |
| 6 | Jobs: state, type, error; owner-only; duplicate execution prevention. | `jobs` (`request_receipts` in v2) | `state` machine; unique `idempotency_key`; conditional queued->running claim; worker checks marker/state before AI call. | Duplicate queue/delivery does not create duplicate execution; owner-only status; terminal states preserved. |
| 7 | *(v2)* Request IDs: original operation results; backend-only; safe retries. | `request_receipts` | Server-issued `request_id` PK; store first safe result/error; replay on repeat. | Repeated request returns original result; different payload with same request ID is rejected per policy. |
| 8 | AI spending: reserved and actual cost, accounting period; backend-only; atomic reservation; retained after user-work deletion. | `ai_spending_ledger`, `ai_budget_periods` | Single-statement conditional budget reserve; ledger row with unique settlement key; no user-delete cascade; reconcile unknowns. | Over-limit reserve fails; duplicate settle is no-op; spending rows remain after user data deletion. |
| 9 | Deletion markers: deleted record identifiers; backend-only; prevent late jobs from restoring deleted work. | `deletion_markers` (+ `deleted_at` fields) | Marker inserted before/with delete action; reads and worker writes check marker first. | Deleted item inaccessible immediately; late job completion cannot recreate deleted record. |

## Version, idempotency, and state rules

### Optimistic concurrency
- Mutate with: `UPDATE <table> SET ..., version = version + 1, updated_at=:now WHERE <pk>=:id AND version=:expected_version`.
- If affected rows != 1, return `CONFLICT` with no overwrite. Client keeps local unsaved text.

### Request idempotency *(v2)*

In v1 there are no request receipts. The `version` check and the job rules in [backend-interfaces.md](../backend-interfaces.md) (Background jobs, rules 5 and 6) cover repeats. The rules below apply from v2.

- `request_receipts.request_id` is server-issued and unique.
- On mutation start: insert receipt `in_progress` with request hash.
- On completion: store safe `result_json` or `error_json` and terminal status.
- On retry: same `request_id` + same canonical payload hash => replay stored first result (or current in-progress status).
- **Proposed policy (pending Backend approval):** same `request_id` + different canonical payload hash => reject as `INVALID_INPUT` (do not replay and do not apply). Backend may alternatively choose conflict-specific handling, but the chosen behavior must be deterministic and documented before implementation.

### Job execution
- Save user input first (session/draft state) and commit that SQL statement before creating/queueing job.
- Job states match backend contract: `queued`, `running`, `succeeded`, `failed`, `unconfirmed`.
- Job claim is conditional: only `queued` -> `running` with version check increments `attempt_count`.
- If DB save succeeds but enqueue outcome is uncertain, keep the job as `queued` and have a reconciler idempotently re-enqueue it (using `idempotency_key`) after confirming it is not already running/terminal; do not add a new state.
- Worker order: load job -> check deletion marker -> recheck auth/limits -> call AI (if allowed) -> validate -> persist result -> finalize receipt (v2).
- `AI_UNCONFIRMED` is terminal for auto-retry; manual/user-initiated retry requires a new request ID/policy decision. In v1, a job that ended `unconfirmed` is not retried ([backend-interfaces.md](../backend-interfaces.md), Background jobs rule 6).

### Spending reservation
- Reserve before AI call with one conditional SQL update against `ai_budget_periods`.
- Insert ledger row as `reserved` with unique `settlement_key`.
- Settle/release with idempotent updates keyed by `settlement_key`; never double-refund.
- Timeout/unknown provider outcome keeps reservation `unknown` until reconciled (no automatic paid retry).

## Privacy and access controls

| Data class | Access | Storage rule |
| --- | --- | --- |
| Owner-private | Record owner only, after ticket/access recheck | Sessions, questions, drafts, guidance, source records, jobs. Never returned to other users. |
| Ticket-shared | Any authorized ticket viewer | Only `criteria_approved_versions` content. |
| Backend-only | Backend/runtime only | Request receipts, AI spending ledger, budget periods, deletion markers. Never returned to UI. |
| Sensitive/external | N/A | No tokens/secrets/private restricted comments/source bodies in DB. Store IDs, versions, statuses, safe metadata. |

Access checks are performed on every operation, including reads (`panel.open`, `session.get`, `guidance.get`, `job.status`, history/compare). If access cannot be confirmed, return `ACCESS_DENIED`/`NOT_FOUND` as contract specifies and no private data.

## Retention and deletion (proposed defaults; pending approval)

All values below are **proposals, not finalized policy**. Product/Backend/Security must confirm before implementation.

| Record | Proposed default (unapproved) | Notes |
| --- | --- | --- |
| Grill sessions (active/paused/ended) | 30 days after `last_activity_at` | Proposed to support resumability; owner may delete earlier. Final window TBD. |
| Grill session questions/answers/skips | Same lifecycle as parent session (30 days after session `last_activity_at`, proposed) | Deleted/inaccessible when parent session is deleted/expired. |
| Criteria drafts | 7 days after `updated_at` (or last activity) if not approved | Aligns with D06 “unfinished drafts 7 days” suggestion; final window TBD. |
| Approved criteria versions | Until explicit ticket-scoped delete/retention policy is approved | Shared ticket history; deletion/export policy TBD. |
| Guidance records | 30 days after `updated_at` | D06 suggestion; private/regenerable. |
| Jobs | 1 day after terminal state (`succeeded`/`failed`/`unconfirmed`) | Keep minimal receipt/audit refs as needed; final window TBD. |
| Request receipts | 30 days after `completed_at`/creation | Must outlive client retry/replay window; final window TBD. |
| Source records | 30 days after `last_checked_at` or when owner work is deleted | Non-authoritative cache of checks; refresh on demand. |
| AI spending ledger / budget periods | Finance/audit retention (TBD), longer than user-work retention | Must survive user-work deletion. |
| Deletion markers | At least as long as related job/receipt retry window (TBD) | Prevent resurrection from late async work. |

### Deletion ordering, partial failures, and reconciliation

Forge SQL statements are executed individually (single statement per query) and there is **no documented multi-statement DB transaction**. Deletion is therefore a controlled multi-step workflow, not an automatic atomic transaction.

**Proposed order (app-enforced):**
1. Authorize request and confirm target scope (owner/ticket/record).
2. Insert `deletion_markers` row first (`record_type`, `record_id`, scope, reason, timestamp). If this fails, return an error and do not treat record as deleted.
3. Soft-mark target record (`deleted_at`, `deleted_by`/reason where present) with a conditional update.
4. Cancel/mark related queued work as not runnable where applicable (idempotent).
5. Return success only after marker exists and target is no longer readable.

**Partial-failure handling (compensating):**
- Marker inserted but target soft-mark fails: record is treated as deleted by reads because marker exists; reconciler retries soft-mark/purge.
- Target soft-marked but marker insert failed: dangerous for resurrection; implementation must prefer marker-first and treat missing marker as reconciliation error (alert/log).
- Delete succeeds but async worker runs late: worker checks marker before any writeback and exits without restoring.
- Purge job fails: data remains hidden (logical delete) and purge is retried later.

**Read/write guards:**
- All reads filter `deleted_at IS NULL` and also exclude records with matching deletion markers.
- All workers/mutators recheck deletion marker immediately before persisting results.
- Physical purge is deferred and never required for immediate inaccessibility.

## Open decisions (Backend/Security/Product)

1. Final retention windows for drafts, jobs, guidance, receipts, and approved versions (D06/G11).
2. Canonical tenant/ticket identifiers from Forge context (`site_id`, `ticket_key` form).
3. Edit vs view authorization mapping for all session/criteria operations (currently aligned to #64 note).
4. Spending unit/currency, budget owner, period boundary, and `AI_UNCONFIRMED` reconciliation policy.
5. Request-receipt payload mismatch behavior for same `request_id` with different canonical payload hash (proposed: reject as `INVALID_INPUT`; needs Backend approval).
6. Whether any source metadata/title can be stored after authorization check (default proposal: no).
7. Approved-criteria deletion/export policy and legal/audit retention obligations.
8. SQL migration ownership and major-version rollout plan for adding `sql` module.

## Verification checklist (DB-01 acceptance)

- [ ] ER diagram exists and covers all 9 required record types plus budget support table.
- [ ] Schema doc defines fields, keys, indexes, privacy, versions, idempotency, retention, deletion.
- [ ] All 9 backend storage requirements mapped to entities and verification criteria.
- [ ] Forge SQL/CES/KVS comparison documented with confirmed limitations and assumptions.
- [ ] Pending decisions listed for retention, authorization, spending, deletion.
- [ ] No app source/manifest/dependency changes made.
