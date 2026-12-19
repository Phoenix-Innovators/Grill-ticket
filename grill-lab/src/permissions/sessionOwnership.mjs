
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

  return {
    ok: true,
    data: {
      isOwner: true
    }
  };
}
