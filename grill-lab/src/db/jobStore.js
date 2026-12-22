// BE-03a (#165): background job records in Forge SQL (the `jobs` table, DB-01).
// Placeholder work (#165) is saved as already finished. Real AI jobs (#77) are saved as queued,
// claimed once by the worker, and finished once: a finished job never changes.

import sql from '@forge/sql';
import { ensureSchemaReady } from './status.js';
import { StoreError } from './sessionStore.js';

const ID_MAX = 36;

/** Saves a finished job and returns its id. */
export async function createSucceededJob(
  { jobId, siteId, ticketKey, ownerAccountId, type, requestId, input },
  deps,
) {
  await ensureSchemaReady(deps);
  const result = { type };
  await sql
    .prepare(
      `INSERT INTO jobs
         (job_id, site_id, ticket_key, owner_account_id, type, state, request_id,
          idempotency_key, input_ref_json, result_ref_json, attempt_count, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
    )
    .bindParams(
      jobId,
      siteId,
      ticketKey,
      ownerAccountId,
      type,
      String(requestId || jobId).slice(0, ID_MAX),
      jobId,
      JSON.stringify(input || {}),
      JSON.stringify(result),
    )
    .execute();
  return jobId;
}

const parseJson = (value) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : (value ?? undefined);
  } catch {
    return undefined;
  }
};

const affected = (res) => Number(res?.rows?.affectedRows ?? 0);

/**
 * Saves a queued AI job. The unique `idempotency_key` means the same work is saved only once:
 * if a job with this key already exists, that job is returned instead and nothing new is queued.
 * Returns { jobId, created, state }.
 */
export async function createQueuedJob(
  { jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey, input },
  deps,
) {
  await ensureSchemaReady(deps);
  await sql
    .prepare(
      `INSERT INTO jobs
         (job_id, site_id, ticket_key, owner_account_id, type, state, request_id,
          idempotency_key, input_ref_json, attempt_count)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, 0)
       ON DUPLICATE KEY UPDATE job_id = job_id`,
    )
    .bindParams(jobId, siteId, ticketKey, ownerAccountId, type, jobId, idempotencyKey, JSON.stringify(input || {}))
    .execute();
  const res = await sql
    .prepare(`SELECT job_id, state FROM jobs WHERE site_id = ? AND idempotency_key = ? LIMIT 1`)
    .bindParams(siteId, idempotencyKey)
    .execute();
  const row = res?.rows?.[0];
  if (!row?.job_id) throw new StoreError('SAVE_FAILED', 'Job not saved');
  return { jobId: row.job_id, created: row.job_id === jobId, state: row.state };
}

/**
 * #169: one owner's jobs on one ticket whose idempotency key starts with `prefix` (for example
 * `turn:{sessionId}:`), newest first. Used to apply the job rules in docs/backend-interfaces.md
 * (Background jobs, rule 6). The prefix is built by the backend from a session id, never from a payload.
 * Like getJob (SEC-04), it is scoped to the site, ticket and owner, and skips deleted and expired jobs.
 */
export async function listJobsByKeyPrefix({ siteId, ticketKey, ownerAccountId, prefix }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
    .prepare(
      `SELECT job_id, state, idempotency_key, result_ref_json FROM jobs
       WHERE site_id = ? AND ticket_key = ? AND owner_account_id = ? AND idempotency_key LIKE ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
       ORDER BY created_at DESC, idempotency_key DESC
       LIMIT 50`,
    )
    .bindParams(siteId, ticketKey, ownerAccountId, `${prefix.replace(/[\\%_]/g, '\\$&')}%`)
    .execute();
  return (res?.rows || []).map((row) => ({
    jobId: row.job_id,
    state: row.state,
    key: row.idempotency_key,
    result: parseJson(row.result_ref_json),
  }));
}

/** Moves a queued job to running. Only one caller can win, so a job is worked on at most once. */
export async function claimJob(jobId) {
  const res = await sql
    .prepare(
      `UPDATE jobs
       SET state = 'running', attempt_count = attempt_count + 1, started_at = CURRENT_TIMESTAMP(3),
           version = version + 1, updated_at = CURRENT_TIMESTAMP(3)
       WHERE job_id = ? AND state = 'queued' AND deleted_at IS NULL`,
    )
    .bindParams(jobId)
    .execute();
  return affected(res) === 1;
}

/** Finishes a running job once. Returns false if it was already finished, so nothing is overwritten. */
export async function finishJob({ jobId, state, result, errorCode }) {
  const res = await sql
    .prepare(
      `UPDATE jobs
       SET state = ?, result_ref_json = ?, error_code = ?, finished_at = CURRENT_TIMESTAMP(3),
           version = version + 1, updated_at = CURRENT_TIMESTAMP(3)
       WHERE job_id = ? AND state = 'running'`,
    )
    .bindParams(state, result === undefined ? null : JSON.stringify(result), errorCode ?? null, jobId)
    .execute();
  return affected(res) === 1;
}

/** Reads a job for the worker (no owner check: the worker runs as the app, never for the screen). */
export async function readJobForWorker(jobId) {
  const res = await sql
    .prepare(
      `SELECT job_id, site_id, ticket_key, owner_account_id, type, state, input_ref_json, deleted_at
       FROM jobs WHERE job_id = ? LIMIT 1`,
    )
    .bindParams(jobId)
    .execute();
  const row = res?.rows?.[0];
  if (!row) return null;
  return {
    jobId: row.job_id,
    siteId: row.site_id,
    ticketKey: row.ticket_key,
    ownerAccountId: row.owner_account_id,
    type: row.type,
    state: row.state,
    input: parseJson(row.input_ref_json) || {},
    deleted: Boolean(row.deleted_at),
  };
}

/**
 * Reads one job. Missing jobs and other people's jobs both return NOT_FOUND.
 * `runningSeconds` (running jobs) and `ageSeconds` (all jobs) are for the stuck-job checks.
 */
export async function getJob({ jobId, siteId, ticketKey, ownerAccountId }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
    .prepare(
      `SELECT job_id, state, result_ref_json, error_code, input_ref_json,
              TIMESTAMPDIFF(SECOND, started_at, CURRENT_TIMESTAMP(3)) AS running_seconds,
              TIMESTAMPDIFF(SECOND, created_at, CURRENT_TIMESTAMP(3)) AS age_seconds
       FROM jobs
       WHERE job_id = ? AND site_id = ? AND ticket_key = ? AND owner_account_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
       LIMIT 1`,
    )
    .bindParams(jobId, siteId, ticketKey, ownerAccountId)
    .execute();
  const row = res?.rows?.[0];
  if (!row) throw new StoreError('NOT_FOUND', 'Job not found');
  const input = parseJson(row.input_ref_json) || {};
  // v1 user-facing jobs are session-bound. Fail closed for legacy/unlinked jobs.
  if (typeof input.sessionId !== 'string' || !input.sessionId) {
    throw new StoreError('NOT_FOUND', 'Job not found');
  }
  return {
    jobId: row.job_id,
    sessionId: input.sessionId,
    state: row.state,
    result: parseJson(row.result_ref_json),
    errorCode: row.error_code || undefined,
    runningSeconds: row.running_seconds == null ? undefined : Number(row.running_seconds),
    ageSeconds: row.age_seconds == null ? undefined : Number(row.age_seconds),
  };
}
