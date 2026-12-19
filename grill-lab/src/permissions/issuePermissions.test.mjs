
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createIssuePermissionChecker,
  createIssueViewChecker
} from './issuePermissions.mjs';

test('allows a user with Jira edit permission', async () => {
  
const api = {
  asUser: () => ({
    requestJira: async (path) => {
      if (path.startsWith('/rest/api/3/issue/')) {
        return {
          ok: true,
          json: async () => ({
            id: '123',
            fields: {
              summary: 'Example issue',
              description: null,
              status: {
                name: 'Open'
              }
            }
          })
        };
      }

      return {
        ok: true,
        json: async () => ({
          permissions: {
            EDIT_ISSUES: {
              havePermission: true
            }
          }
        })
      };
    }
  })
};

  const route = (strings, ...values) =>
    strings.reduce(
      (result, part, index) =>
        result + part + (values[index] ?? ''),
      ''
    );

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, true);
  assert.equal(result.data.canEdit, true);
});

test('blocks a user without Jira edit permission', async () => {
  
const api = {
  asUser: () => ({
    requestJira: async (path) => {
      if (path.startsWith('/rest/api/3/issue/')) {
        return {
          ok: true,
          json: async () => ({
            id: '123',
            fields: {
              summary: 'Example issue',
              description: null,
              status: {
                name: 'Open'
              }
            }
          })
        };
      }

      return {
        ok: true,
        json: async () => ({
          permissions: {
            EDIT_ISSUES: {
              havePermission: false
            }
          }
        })
      };
    }
  })
};


  const route = (strings, ...values) =>
    strings.reduce(
      (result, part, index) =>
        result + part + (values[index] ?? ''),
      ''
    );

  const context = {
    accountId: 'view-only-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_ALLOWED');
});


test('denies access when Jira returns an error', async () => {
  
const calls = [];

const api = {
  asUser: () => ({
    requestJira: async (path) => {
      calls.push(path);

      if (path.startsWith('/rest/api/3/issue/')) {
        return {
          ok: true,
          json: async () => ({
            id: '123',
            fields: {
              summary: 'Example issue',
              description: null,
              status: {
                name: 'Open'
              }
            }
          })
        };
      }

      return {
        ok: false,
        status: 403
      };
    }
  })
};


  const route = (strings, ...values) =>
    strings.reduce(
      (result, part, index) =>
        result + part + (values[index] ?? ''),
      ''
    );

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.deepEqual(calls, [
  '/rest/api/3/issue/TEST-123?fields=summary,description,status,updated',
  '/rest/api/3/mypermissions?issueKey=TEST-123&permissions=EDIT_ISSUES'
]);
});


test('denies access when the Jira request fails', async () => {
  
const calls = [];

const api = {
  asUser: () => ({
    requestJira: async (path) => {
      calls.push(path);

      if (path.startsWith('/rest/api/3/issue/')) {
        return {
          ok: true,
          json: async () => ({
            id: '123',
            fields: {
              summary: 'Example issue',
              description: null,
              status: {
                name: 'Open'
              }
            }
          })
        };
      }

      throw new Error('Network unavailable');
    }
  })
};

  const route = (strings, ...values) =>
    strings.reduce(
      (result, part, index) =>
        result + part + (values[index] ?? ''),
      ''
    );

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.deepEqual(calls, [
  '/rest/api/3/issue/TEST-123?fields=summary,description,status,updated',
  '/rest/api/3/mypermissions?issueKey=TEST-123&permissions=EDIT_ISSUES'
]);
});


test('denies access when account ID is missing', async () => {
  let apiCalled = false;

  const api = {
    asUser: () => {
      apiCalled = true;
      throw new Error('API should not be called');
    }
  };

  const route = () => '';

  const context = {
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(apiCalled, false);
});


test('denies access when Jira permission data is missing', async () => {
  
const calls = [];

const api = {
  asUser: () => ({
    requestJira: async (path) => {
      calls.push(path);

      if (path.startsWith('/rest/api/3/issue/')) {
        return {
          ok: true,
          json: async () => ({
            id: '123',
            fields: {
              summary: 'Example issue',
              description: null,
              status: {
                name: 'Open'
              }
            }
          })
        };
      }

      return {
        ok: true,
        json: async () => ({
          permissions: {}
        })
      };
    }
  })
};


  const route = (strings, ...values) =>
  strings.reduce(
    (result, part, index) =>
      result + part + (values[index] ?? ''),
    ''
  );

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.deepEqual(calls, [
  '/rest/api/3/issue/TEST-123?fields=summary,description,status,updated',
  '/rest/api/3/mypermissions?issueKey=TEST-123&permissions=EDIT_ISSUES'
]);
});


test('allows a user with Jira view access', async () => {
  const api = {
    asUser: () => ({
      requestJira: async () => ({
        ok: true,
        json: async () => ({
          id: '123',
          fields: {
            summary: 'Example issue',
            description: null,
            status: {
              name: 'Open'
            }
          }
        })
      })
    })
  };

  const route = () => '';

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canViewIssue = createIssueViewChecker(api, route);
  const result = await canViewIssue(context);

  assert.deepEqual(result, {
    ok: true,
    data: {
      canView: true
    }
  });
});


test('denies a user without Jira view access', async () => {
  const api = {
    asUser: () => ({
      requestJira: async () => ({
        ok: false,
        status: 403
      })
    })
  };

  const route = () => '';

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canViewIssue = createIssueViewChecker(api, route);
  const result = await canViewIssue(context);

  assert.deepEqual(result, {
    ok: false,
    error: {
      code: 'ACCESS_DENIED',
      message: 'Jira issue access could not be confirmed.',
      retryable: false
    }
  });
});

test('does not check edit permission when view access is denied', async () => {
  const calls = [];

  const api = {
    asUser: () => ({
      requestJira: async (path) => {
        calls.push(path);

        return {
          ok: false,
          status: 403
        };
      }
    })
  };

  const route = (strings, ...values) =>
    strings.reduce(
      (result, part, index) =>
        result + part + (values[index] ?? ''),
      ''
    );

  const context = {
    accountId: 'test-user',
    installContext: 'test-installation',
    extension: {
      issue: {
        key: 'TEST-123'
      }
    }
  };

  const canEditIssue = createIssuePermissionChecker(api, route);
  const result = await canEditIssue(context);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');

  assert.deepEqual(calls, [
    '/rest/api/3/issue/TEST-123?fields=summary,description,status,updated'
  ]);
});
