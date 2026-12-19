// BE-03a (#165): background job records in Forge SQL (the `jobs` table, DB-01).
// PR 1 has no AI yet, so each question job is saved as already finished.
// PR 2 (#128, #77) will queue real AI jobs and update their state here.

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

/** Reads one job. Missing jobs and other people's jobs both return NOT_FOUND. */
export async function getJob({ jobId, siteId, ticketKey, ownerAccountId }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
    .prepare(
      `SELECT job_id, state, result_ref_json, error_code FROM jobs
       WHERE job_id = ? AND site_id = ? AND ticket_key = ? AND owner_account_id = ?
         AND deleted_at IS NULL
       LIMIT 1`,
    )
    .bindParams(jobId, siteId, ticketKey, ownerAccountId)
    .execute();
  const row = res?.rows?.[0];
  if (!row) throw new StoreError('NOT_FOUND', 'Job not found');

  let result;
  try {
    result = typeof row.result_ref_json === 'string' ? JSON.parse(row.result_ref_json) : row.result_ref_json;
  } catch {
    result = undefined;
  }
  return { jobId: row.job_id, state: row.state, result: result || undefined, errorCode: row.error_code || undefined };
}
