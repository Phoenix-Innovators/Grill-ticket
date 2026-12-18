import crypto from 'node:crypto';
import sql from '@forge/sql';
import { ensureSchemaReady } from './status.js';
import { StoreError } from './sessionStore.js';

function hashPayload(operation, payload) {
  const stable = JSON.stringify({ operation, payload: payload ?? null });
  return crypto.createHash('sha256').update(stable).digest('hex');
}

export async function withRequestReceipt(
  { requestId, siteId, ticketKey, ownerAccountId, operation, payload },
  work,
  deps
) {
  if (!requestId || typeof requestId !== 'string') {
    throw new StoreError('INVALID_INPUT', 'requestId is required');
  }

  await ensureSchemaReady(deps);
  const requestHash = hashPayload(operation, payload);

  const existing = await sql
    .prepare(
      `SELECT status, request_hash, result_json
       FROM request_receipts
       WHERE request_id = ? AND site_id = ? AND owner_account_id = ?
       LIMIT 1`
    )
    .bindParams(requestId, siteId, ownerAccountId)
    .execute();

  const row = existing?.rows?.[0];
  if (row) {
    if (row.request_hash !== requestHash) {
      throw new StoreError('INVALID_INPUT', 'requestId reused with different payload');
    }
    if (row.status === 'completed' && row.result_json) {
      return typeof row.result_json === 'string' ? JSON.parse(row.result_json) : row.result_json;
    }
    throw new StoreError('CONFLICT', 'Request is already in progress');
  }

  await sql
    .prepare(
      `INSERT INTO request_receipts
         (request_id, site_id, ticket_key, owner_account_id, operation, request_hash, status)
       VALUES (?, ?, ?, ?, ?, ?, 'in_progress')`
    )
    .bindParams(requestId, siteId, ticketKey || '', ownerAccountId, operation, requestHash)
    .execute();

  const result = await work();

  await sql
    .prepare(
      `UPDATE request_receipts
       SET status = 'completed', result_json = ?, completed_at = CURRENT_TIMESTAMP(3)
       WHERE request_id = ? AND site_id = ? AND owner_account_id = ?`
    )
    .bindParams(JSON.stringify(result), requestId, siteId, ownerAccountId)
    .execute();

  return result;
}
