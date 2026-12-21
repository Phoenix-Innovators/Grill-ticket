// BE-03a (#165): checks the current user's access to this ticket, using their own Jira permissions.
// A stand-in until the shared helper from SEC-04 (#64) exists. It fails closed:
// if access can't be confirmed, the user is treated as having none.


// SEC-04 (#64): shared ticket authorization adapter.
// Uses the current user's Jira access and fails closed
// when permissions cannot be confirmed.

import {
  createIssuePermissionChecker
} from '../permissions/issuePermissions.mjs';

export function createTicketAccessChecker(api, route) {
  const canEditIssue = createIssuePermissionChecker(api, route);

  return async function checkTicketAccess(context) {
    try {
      const result = await canEditIssue(context);

      if (
        result?.ok === true &&
        result?.data?.canEdit === true
      ) {
        return {
          canView: true,
          canEdit: true
        };
      }

      if (
        result?.ok === false &&
        result?.error?.code === 'NOT_ALLOWED'
      ) {
        return {
          canView: true,
          canEdit: false
        };
      }

      return {
        canView: false,
        canEdit: false
      };
    } catch {
      return {
        canView: false,
        canEdit: false
      };
    }
  };
}

