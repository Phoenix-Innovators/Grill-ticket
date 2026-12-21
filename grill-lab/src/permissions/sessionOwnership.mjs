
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

  // Reject missing, invalid or expired timestamps.
  if (expiresAtValue !== null) {
    const expiration = expiresAtValue;

    if (
      !(expiration instanceof Date) &&
      (
        typeof expiration !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expiration)
      )
    ) {
      return notFound();
    }

    const expiresAt = new Date(expiration).getTime();

    if (
      !Number.isFinite(expiresAt) ||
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
