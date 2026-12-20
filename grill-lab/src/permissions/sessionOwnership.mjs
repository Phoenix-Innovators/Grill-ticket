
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

  if (
    session.owner_account_id !== identity.accountId ||
    session.site_id !== identity.siteId ||
    session.ticket_key !== identity.ticketKey
  ) {
    return notFound();
  }

  // Deleted sessions must never be accessible.
  if (session.deleted_at !== null) {
    return notFound();
  }

  // Reject missing, invalid or expired timestamps.
  if (session.expires_at !== null) {
    const expiration = session.expires_at;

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
