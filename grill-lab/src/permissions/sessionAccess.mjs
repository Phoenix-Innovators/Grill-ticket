
import { checkSessionOwnership } from './sessionOwnership.mjs';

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

// Revalidates the current Jira issue as the caller (edit access) before using
// session-bound data. v1 has no persisted restricted-source associations; callers
// must fail closed if any are later introduced without a matching revalidator.
export function createSessionAccessChecker({
  canEditIssue,
  revalidateSources
} = {}) {
  return async function checkSessionAccess({
    context,
    session,
    identity,
    sourceIds = []
  } = {}) {
    try {
      // Required security checks must be available.
      if (
        typeof canEditIssue !== 'function' ||
        typeof revalidateSources !== 'function'
      ) {
        return accessDenied();
      }

      // Confirm identity matches the authenticated caller.
      if (
        !context?.accountId ||
        context.accountId !== identity?.accountId ||
        context?.extension?.issue?.key !== identity?.ticketKey ||
        !context?.cloudId ||
        context.cloudId !== identity?.siteId
      ) {
        return accessDenied();
      }

      // Confirm ownership of the private session.
      const ownership = checkSessionOwnership(session, identity);

      if (ownership.ok !== true) {
        return ownership;
      }

      // Recheck current Jira edit permissions.
      const permission = await canEditIssue(context);

      if (
        permission?.ok !== true ||
        permission?.data?.canEdit !== true
      ) {
        return accessDenied();
      }

      // Require fresh verification of associated sources.
      const sources = await revalidateSources({
        context,
        session,
        identity,
        sourceIds
      });

      if (
        sources?.ok !== true ||
        sources?.data?.allSourcesVerified !== true
      ) {
        return accessDenied();
      }

      return {
        ok: true,
        data: {
          canAccess: true
        }
      };
    } catch {
      return accessDenied();
    }
  };
}
