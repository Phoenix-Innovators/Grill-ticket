// SEC-04: persisted restricted-source associations. v1 stores source records by
// site/ticket/owner, but no v1 code creates them. If any do exist, they cannot be
// verified by the current Jira issue check alone, so callers must fail closed.

import sql from '@forge/sql';
import { ensureSchemaReady } from './status.js';
import { StoreError } from './sessionStore.js';

const MAX_SOURCE_RECORDS = 1000;

function rejected() {
  throw new StoreError('ACCESS_DENIED', 'Restricted source access could not be confirmed.');
}

function validText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

export async function listAssociatedSourceIds(
  { siteId, ticketKey, ownerAccountId },
  deps,
) {
  await ensureSchemaReady(deps);

  // Invalid scope is an authorization failure, not "no associations".
  if (
    !validText(siteId) ||
    !validText(ticketKey) ||
    !validText(ownerAccountId)
  ) {
    rejected();
  }

  // Read one extra row so a truncated result cannot look like a complete result.
  const res = await sql
    .prepare(
      `SELECT source_id, source_type FROM source_records
       WHERE site_id = ? AND ticket_key = ? AND owner_account_id = ?
         AND deleted_at IS NULL
       LIMIT 1001`,
    )
    .bindParams(siteId, ticketKey, ownerAccountId)
    .execute();

  const rows = res?.rows;
  if (!Array.isArray(rows)) rejected();
  if (rows.length > MAX_SOURCE_RECORDS) rejected();

  // A malformed row must fail the whole authorization decision. Silently
  // dropping it would turn an unverifiable source into "no restricted source".
  return rows.map((row) => {
    if (
      !row ||
      !validText(row.source_id) ||
      !validText(row.source_type)
    ) {
      rejected();
    }
    return { id: row.source_id, type: row.source_type };
  });
}
