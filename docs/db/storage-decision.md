# DB-01 storage decision (proposed)

Status: **Proposed — Forge SQL (SQL-only) for MVP**, pending Backend/Security review. No implementation/deploy performed.

## Decision summary

| Option | Role | MVP recommendation |
| --- | --- | --- |
| Forge SQL | Primary system of record | **Recommended (proposed)** |
| Custom Entity Store (CES) | Alternative for conditional atomic key transactions | Not primary; optional narrow fallback only if proven necessary |
| Key-Value Store (KVS) | Simple key/value config data | Not suitable for DB-01 domain records |

**Recommendation:** Use **Forge SQL only** for DB-01 MVP records (sessions, questions, drafts, approved criteria, guidance, source records, jobs, request receipts, AI spending, deletion markers). Handle atomicity gaps with app-enforced invariants and compensating/idempotent workflows.

## Requirements driving the decision

Backend-provided DB-01 requirements:
1. Grill sessions (status/questions/answers/skips/clarity, owner-only, resumable, version checks).
2. Criteria drafts (criteria/open decisions, owner-only, version checks).
3. Approved criteria (exact text/open decisions/version/author/timestamp, ticket-viewer visible, immutable history, conflict-safe approval).
4. Guidance (response/source versions/criteria version, owner-only, freshness checks).
5. Source records (ID/type/version/status, owner-only, auth rechecked before displaying titles).
6. Jobs (state/type/error, owner-only, duplicate execution prevention).
7. Request IDs (original operation results, backend-only, safe retries).
8. AI spending (reserved/actual cost, accounting period, backend-only, atomic reservation, retention after user-work deletion).
9. Deletion markers (deleted record identifiers, backend-only, prevent late jobs restoring deleted work).

Cross-cutting constraints: save user input before starting AI job; reject stale versions without overwrite; repeated requests return first result; deleted/expired work inaccessible immediately; retention and user-controlled deletion undecided.

## Platform capability check (official Atlassian docs)

Sources (official Atlassian Forge docs; reverify before implementation):
- [Forge SQL](https://developer.atlassian.com/platform/forge/storage-reference/sql/)
- [Execute SQL operations](https://developer.atlassian.com/platform/forge/storage-reference/sql-api)
- [SQL query policy](https://developer.atlassian.com/platform/forge/storage-reference/sql-query-policy)
- [Manage database schemas](https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema)
- [Custom Entity Store](https://developer.atlassian.com/platform/forge/storage-reference/entities)
- [Storing data in custom entities](https://developer.atlassian.com/platform/forge/storage-reference/entities-api)
- [Executing Custom Entity Store transactions](https://developer.atlassian.com/platform/forge/storage-reference/entities-transactions)
- [KVS and Custom Entity Store limits](https://developer.atlassian.com/platform/forge/limits-kvs-ce)
- [Key-Value Store](https://developer.atlassian.com/platform/forge/storage-reference/kvs)
- [Storing unencrypted key-value pairs](https://developer.atlassian.com/platform/forge/storage-reference/kvs-api)

Capability notes below are based on those sources and must be reverified before implementation (do not treat this document as live platform verification).

### Forge SQL (confirmed in referenced docs)

- Hosted MySQL/TiDB-based SQL per app installation; tenant/install scoped.
- **No foreign keys / no cascade.** Joins allowed; referential integrity is app-enforced.
- **Each SQL statement can only contain a single query.**
- DML through prepared statements / `executeRaw`; DDL through migration runner.
- Per-install limits: 1 GiB (prod) / 256 MiB (staging) / 128 MiB (dev/custom), 200 tables, 150 DML RPS, 25 DDL RPM, 6 MiB per row, 62.5s total query time/min.
- Per-query limits: 16 MiB memory/query, 1 MiB request, 4 MiB response, 5s SELECT timeout, 10s INSERT/UPDATE/DELETE timeout, 20s DDL timeout.
- Adding SQL to existing app requires manifest SQL module and major version upgrade/consent path.
- No documented `BEGIN/COMMIT/ROLLBACK` multi-statement transaction API in Forge SQL SDK docs.

### Custom Entity Store (confirmed in referenced docs)

- Structured entities with typed attributes and indexes; install scoped; `storage:app` scope.
- Transactions (`kvs.transact()`): multiple conditional operations committed if all conditions met, rolled back together.
- Transaction limits: max 25 operations, each key only once per transaction, 4 MiB payload, transaction treated as single write for rate limit; `set` quota applies.
- Entity limits: 20 entities/app, 7 indexes/entity, 50 attributes/entity, 240 KiB value, 500-char key, index/schema evolution constraints (no backport; index delete restrictions after staging/prod).
- Good for conditional atomic key operations; less natural for relational history/queries.

### KVS (confirmed in referenced docs)

- Simple key/value storage with query/batch/TTL/transactions (KVS tx model).
- Same install scoping and key/value size constraints as storage platform.
- Best for small config/preferences; poor fit for relational records, approval history, job ledgers, and audit queries.

## Comparison

| Criterion | Forge SQL | CES | KVS |
| --- | --- | --- | --- |
| Relational/history model (sessions, drafts, approvals, jobs) | Strong | Moderate (manual keys/indexes) | Weak |
| Immutable approval history + compare | Strong (append-only rows) | Possible but awkward | Poor |
| Version conflict checks | Strong (`UPDATE ... WHERE version=?`) | Strong (conditions/tx) | Manual |
| Idempotency receipts | Strong (`request_id` unique + replay row) | Strong for key-based dedupe | Moderate |
| Atomic reservation | Single-statement atomic; multi-step needs compensation | Tx can coordinate keys (25-op limit) | Weak |
| Duplicate async job protection | Good (state+idempotency key) | Good (conditional tx) | Weak |
| Query/filter needs | Strong SQL indexes | Limited to entity indexes/query patterns | Limited |
| Schema evolution | DDL migrations | Manifest entity/index constraints | Minimal |
| Operational complexity | One datastore | Two datastores if hybrid | One but poor fit |
| Main risk | No multi-statement DB tx; no FKs | 240KiB/25-op/index limits; hybrid consistency | Cannot model domain safely |

## Why SQL-only is the simplest MVP choice

The DB-01 domain is relational and audit-oriented (versioned drafts, immutable approvals, job state, idempotency receipts, spend ledger). Forge SQL models these directly with tables/indexes and simple conditional updates.

A SQL+CES hybrid would add a second storage model and cross-store failure modes. It would not provide atomicity across SQL and CES anyway, so it increases complexity without delivering true end-to-end atomicity.

## Confirmed limitations (must be designed around)

1. **No multi-statement SQL transaction** (documented single-query-per-statement; no tx API). Cross-table atomic workflows require compensation.
2. **No foreign keys/cascade**. Integrity/orphans are app-enforced.
3. **Single-statement atomicity only**. Use conditional `UPDATE ... WHERE ...` for reservations/version checks.
4. **At-least-once async delivery / external AI uncertainty**. Jobs must be idempotent; `AI_UNCONFIRMED` cannot be auto-retried on unknown paid outcome.
5. **Immediate logical inaccessibility, not immediate physical purge**. Deletion markers hide data; Forge-hosted storage has retention/backup behavior.
6. **Size/time limits**. SQL row/request/response/timeouts and CES/KVS 240KiB limits constrain payload design.

## Compensating recovery mechanisms (SQL-only MVP)

Forge SQL operations are single statements; there is no documented multi-statement DB transaction. Multi-step flows use explicit ordering + reconciliation.

| Risk | Mechanism | Recovery |
| --- | --- | --- |
| Save succeeded, job enqueue failed/uncertain | Save user input first; create/persist job row as `queued` (contract state) before or around enqueue attempt; record enqueue outcome in logs/metadata as implementation detail | Reconciler idempotently re-enqueues `queued` jobs whose enqueue outcome is uncertain, using `idempotency_key` and skipping running/terminal jobs |
| Duplicate async delivery | Unique `idempotency_key`; job claim `queued->running` with version check | Second delivery sees non-queued/claimed state and exits |
| Request retried by client | `request_receipts.request_id` PK stores first result | Same request+same hash => return stored result; same request+different hash => proposed reject as `INVALID_INPUT` (pending Backend approval) |
| Budget reserved but ledger write/settle incomplete | Single-statement conditional reserve; ledger row with unique `settlement_key`; statuses `reserved/settled/released/unknown` | Reconciliation job compares budget/ledger; idempotent settle/release |
| AI timeout with unknown provider outcome | Mark job/spend `unconfirmed/unknown`; no auto paid retry | Manual/reconciled follow-up per policy |
| Stale write | `version` optimistic concurrency on mutable rows | Return `CONFLICT`; keep user text |
| Deletion partial failure / late write-back | Insert deletion marker first, then soft-mark record; workers check marker before write | Marker-present means inaccessible; reconciler retries missing soft-mark/purge; worker skips writeback |
| Orphaned records (no FK) | App-level ownership checks and periodic integrity scan | Reconciler cleans/flags orphans; audit log |

## Data consistency risks (accepted for MVP, pending approval)

- **Reservation + ledger + job creation** is not one DB transaction: possible temporary inconsistency; mitigated by idempotent keys and reconciliation.
- **Input save + job row + queue publish** is multi-step: possible stuck job; mitigated by recoverable job state.
- **Cross-system AI call** cannot be exactly-once: possible unknown charge/result; mitigated by `AI_UNCONFIRMED` and no blind retry.
- **Logical delete only**: hidden immediately in app (marker/read guards), physical purge delayed by retention/backups; marker/soft-delete steps are compensating, not one SQL transaction.

## Assumptions requiring Backend/Security approval

- SQL-only compensating model is acceptable for MVP (no distributed transaction requirement).
- Budget owner, accounting period, currency/credits, reservation max, and unknown-outcome policy are defined.
- Retention windows and user-controlled deletion scope are approved.
- Ticket view/edit authorization mapping is confirmed (including session operations requiring edit per #64).
- No restricted source titles/content/private comments are stored; only IDs/type/version/status/safe metadata.
- Canonical `site_id` and `ticket_key` identifiers are available from Forge context.
- Major-version manifest update for SQL module is acceptable when implementation starts.

## Acceptance mapping

This decision supports DB-01 acceptance by:
- selecting a primary storage option with verified platform limits;
- documenting SQL/CES/KVS tradeoffs;
- explicitly calling out transaction/atomicity limitations;
- defining compensating recovery mechanisms for idempotency, jobs, spending, and deletion;
- listing pending Backend/Security/Product decisions before implementation.
