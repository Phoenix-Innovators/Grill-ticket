// BE-03a (#165): checks the current user's access to this ticket, using their own Jira permissions.
// A stand-in until the shared helper from SEC-04 (#64) exists. It fails closed:
// if access can't be confirmed, the user is treated as having none.

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * @returns {(context: object) => Promise<{canView: boolean, canEdit: boolean}>}
 */
export function createTicketAccessChecker(api, route) {
  return async function checkTicketAccess(context) {
    const issueKey = context?.extension?.issue?.key;
    if (!context?.accountId || typeof issueKey !== 'string' || !ISSUE_KEY.test(issueKey)) {
      return { canView: false, canEdit: false };
    }
    try {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=BROWSE_PROJECTS,EDIT_ISSUES`,
      );
      if (!response.ok) return { canView: false, canEdit: false };
      const { permissions } = await response.json();
      const canView = permissions?.BROWSE_PROJECTS?.havePermission === true;
      const canEdit = canView && permissions?.EDIT_ISSUES?.havePermission === true;
      return { canView, canEdit };
    } catch {
      return { canView: false, canEdit: false };
    }
  };
}
