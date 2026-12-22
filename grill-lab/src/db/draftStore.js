// BE-03a (#165): private criteria drafts in Forge SQL (the `criteria_drafts` table, DB-01).
// Drafts are owner-only and belong to one session. criteria.draft reuses a session's draft,
// so a session normally has a single draft (version 1).

import sql from '@forge/sql';
import { ensureSchemaReady } from './status.js';
import { StoreError } from './sessionStore.js';

const parse = (value, fallback) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : (value ?? fallback);
  } catch {
    return fallback;
  }
};

const toDraft = (row) => ({
  draftId: row.draft_id,
  sessionId: row.session_id,
  ticketKey: row.ticket_key,
  version: Number(row.version),
  criteria: parse(row.criteria_json, []),
  openDecisions: parse(row.open_decisions_json, []),
});

/** Saves a new draft version for this session and returns it. */
export async function saveDraft(
  { draftId, siteId, ticketKey, sessionId, ownerAccountId, criteria, openDecisions },
  deps,
) {
  await ensureSchemaReady(deps);
  const latest = await sql
    .prepare(
      `SELECT MAX(version) AS max_version FROM criteria_drafts
       WHERE session_id = ? AND site_id = ? AND owner_account_id = ?`,
    )
    .bindParams(sessionId, siteId, ownerAccountId)
    .execute();
  const version = (Number(latest?.rows?.[0]?.max_version) || 0) + 1;

  await sql
    .prepare(
      `INSERT INTO criteria_drafts
         (draft_id, site_id, ticket_key, session_id, owner_account_id, version,
          criteria_json, open_decisions_json, source_snapshot_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bindParams(
      draftId,
      siteId,
      ticketKey,
      sessionId,
      ownerAccountId,
      version,
      JSON.stringify(criteria || []),
      JSON.stringify(openDecisions || []),
      JSON.stringify({}),
    )
    .execute();

  return { draftId, sessionId, ticketKey, version, criteria: criteria || [], openDecisions: openDecisions || [] };
}

/**
 * The caller's latest draft for one session on this ticket.
 * Missing and not-yours both return NOT_FOUND.
 */
export async function getLatestDraft({ siteId, ticketKey, ownerAccountId, sessionId }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
    .prepare(
      `SELECT * FROM criteria_drafts
       WHERE site_id = ? AND ticket_key = ? AND owner_account_id = ? AND session_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
       ORDER BY version DESC, updated_at DESC
       LIMIT 1`,
    )
    .bindParams(siteId, ticketKey, ownerAccountId, sessionId)
    .execute();
  const row = res?.rows?.[0];
  if (!row) throw new StoreError('NOT_FOUND', 'Draft not found');
  return toDraft(row);
}
