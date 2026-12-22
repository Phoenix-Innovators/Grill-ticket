
function notFound() {
  return {
    ok: false,
    error: {
      code: 'NOT_FOUND',
      message: 'Session could not be found.',
      retryable: false
    }
  };
}

const ISO_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const SQL_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;

function parseUtcTimestamp(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }

  if (typeof value !== 'string') {
    return null;
  }

  const match = ISO_UTC_TIMESTAMP.exec(value) || SQL_UTC_TIMESTAMP.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millisecond = match[7] ? Number(match[7].padEnd(3, '0')) : 0;

  if (
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    hour < 0 || hour > 23 ||
    minute < 0 || minute > 59 ||
    second < 0 || second > 59 ||
    millisecond < 0 || millisecond > 999
  ) {
    return null;
  }

  const time = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const parsed = new Date(time);

  // Reject invalid calendar dates (for example 2026-02-30) that Date.UTC would roll over.
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute ||
    parsed.getUTCSeconds() !== second ||
    parsed.getUTCMilliseconds() !== millisecond
  ) {
    return null;
  }

  return time;
}

// Accepts DB-shaped rows (owner_account_id/...) or domain sessions (ownerAccountId/...).
export function checkSessionOwnership(session, identity) {
  if (
    !session ||
    typeof identity?.accountId !== 'string' ||
    !identity.accountId.trim() ||
    typeof identity?.siteId !== 'string' ||
    !identity.siteId.trim() ||
    typeof identity?.ticketKey !== 'string' ||
    !identity.ticketKey.trim()
  ) {
    return notFound();
  }

  const ownerAccountId = session.owner_account_id ?? session.ownerAccountId;
  const siteId = session.site_id ?? session.siteId;
  const ticketKey = session.ticket_key ?? session.ticketKey;
  const deletedAt = session.deleted_at === undefined ? session.deletedAt : session.deleted_at;
  const expiresAtValue = session.expires_at === undefined ? session.expiresAt : session.expires_at;

  if (
    ownerAccountId !== identity.accountId ||
    siteId !== identity.siteId ||
    ticketKey !== identity.ticketKey
  ) {
    return notFound();
  }

  // Deleted sessions must never be accessible.
  if (deletedAt !== null) {
    return notFound();
  }

  // Reject missing, invalid or expired timestamps. Null means no expiry.
  if (expiresAtValue !== null) {
    const expiresAt = parseUtcTimestamp(expiresAtValue);

    if (
      expiresAt === null ||
      expiresAt <= Date.now()
    ) {
      return notFound();
    }
  }

  return {
    ok: true,
    data: {
      isOwner: true
    }
  };
}
