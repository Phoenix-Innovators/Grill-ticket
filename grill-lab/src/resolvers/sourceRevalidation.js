function accessDenied() {
  return {
    ok: false,
    error: {
      code: 'ACCESS_DENIED',
      message: 'Session access could not be confirmed.',
      retryable: false
    }
  };
}

const TICKET_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

function validText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

function normalizeIdList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;

  const ids = new Set();
  for (const id of value) {
    if (!validText(id)) return null;
    ids.add(id);
  }
  return [...ids];
}

function sameIds(left, right) {
  return left.length === right.length && left.every((id) => right.includes(id));
}

// v1 sessions do not carry source associations, but the revalidator still has
// to fail closed if a caller supplies malformed or conflicting ones.
function sessionSourceIds(session) {
  if (!session || typeof session !== 'object' || Array.isArray(session)) return null;

  const hasInline = Object.prototype.hasOwnProperty.call(session, 'sourceIds') &&
    session.sourceIds !== undefined && session.sourceIds !== null;
  const hasAssociated = Object.prototype.hasOwnProperty.call(session, 'associatedSourceIds') &&
    session.associatedSourceIds !== undefined && session.associatedSourceIds !== null;

  if (!hasInline && !hasAssociated) return [];

  const inline = hasInline ? normalizeIdList(session.sourceIds) : [];
  const associated = hasAssociated ? normalizeIdList(session.associatedSourceIds) : [];
  if (inline === null || associated === null) return null;
  if (hasInline && hasAssociated && !sameIds(inline, associated)) return null;

  return [...new Set([...inline, ...associated])];
}

function trustedScope(context, identity) {
  const accountId = context?.accountId;
  const siteId = context?.cloudId;
  const ticketKey = context?.extension?.issue?.key;

  if (
    !validText(accountId) ||
    !validText(siteId) ||
    !validText(ticketKey) ||
    !TICKET_KEY.test(ticketKey) ||
    !validText(identity?.accountId) ||
    !validText(identity?.siteId) ||
    !validText(identity?.ticketKey) ||
    identity.accountId !== accountId ||
    identity.siteId !== siteId ||
    identity.ticketKey !== ticketKey
  ) {
    return null;
  }

  return { siteId, ticketKey, ownerAccountId: accountId };
}

// v1 restricted source is the current Jira issue, freshly revalidated by the
// asUser permission/read checker. Persisted source associations are listed from
// the trusted database and fail closed: checking the current Jira issue does not
// verify any other source.
export function createSourceRevalidator({ listSources } = {}) {
  return async function revalidateSources({
    context,
    session,
    identity,
    sourceIds
  } = {}) {
    try {
      const scope = trustedScope(context, identity);
      if (!scope || typeof listSources !== 'function') return accessDenied();

      const inlineIds = normalizeIdList(sourceIds);
      const storedOnSession = sessionSourceIds(session);
      if (inlineIds === null || storedOnSession === null) return accessDenied();
      if (inlineIds.length && storedOnSession.length && !sameIds(inlineIds, storedOnSession)) {
        return accessDenied();
      }

      const persisted = await listSources(scope);
      if (!Array.isArray(persisted)) return accessDenied();

      const ids = new Set([...inlineIds, ...storedOnSession]);
      for (const source of persisted) {
        if (
          !source ||
          typeof source !== 'object' ||
          Array.isArray(source) ||
          !validText(source.id) ||
          !validText(source.type)
        ) {
          return accessDenied();
        }
        ids.add(source.id);
      }

      if (ids.size === 0) {
        return { ok: true, data: { allSourcesVerified: true, verifiedSourceIds: [] } };
      }
      // No other source type has a v1 revalidator, so any persisted association fails closed.
      return accessDenied();
    } catch {
      return accessDenied();
    }
  };
}
