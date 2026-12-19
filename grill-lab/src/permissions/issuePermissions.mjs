import { createJiraIssueReader } from '../resolvers/source-access.mjs';
function accessDenied() {
  return {
    ok: false,
    error: {
      code: 'ACCESS_DENIED',
      message: 'Jira issue access could not be confirmed.',
      retryable: false
    }
  };
}

function notAllowed() {
  return {
    ok: false,
    error: {
      code: 'NOT_ALLOWED',
      message: 'You need edit access to this Jira issue.',
      retryable: false
    }
  };
}

export function createIssueViewChecker(api, route) {
  const readJiraIssue = createJiraIssueReader(api, route);

  return async function canViewIssue(context) {
    try {
      const result = await readJiraIssue(context);

      if (result?.ok !== true) {
        return accessDenied();
      }

      return {
        ok: true,
        data: {
          canView: true
        }
      };
    } catch (error) {
      return accessDenied();
    }
  };
}

export function createIssuePermissionChecker(api, route) {
  const canViewIssue = createIssueViewChecker(api, route);

  return async function canEditIssue(context) {
    const accountId = context?.accountId;
    const installContext = context?.installContext;
    const issueKey = context?.extension?.issue?.key;

    if (
      typeof accountId !== 'string' || !accountId ||
      typeof installContext !== 'string' || !installContext ||
      typeof issueKey !== 'string' ||
      !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)
    ) {
      return accessDenied();
    }

    try {
      const viewResult = await canViewIssue(context);

      if (viewResult?.ok !== true) {
         return accessDenied();
      }
      const response = await api.asUser().requestJira(
        route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`
      );

      if (!response.ok) {
        return accessDenied();
      }

      const data = await response.json();
      const permission = data?.permissions?.EDIT_ISSUES;

     
if (typeof permission?.havePermission !== 'boolean') {
  return accessDenied();
}

if (permission.havePermission === false) {
  return notAllowed();
}


      return {
        ok: true,
        data: {
          canEdit: true
        }
      };
    } catch (error) {
      return accessDenied();
    }
  };
}
