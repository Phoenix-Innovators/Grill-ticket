// BE-03a (#165): the ticket access check uses the user's own Jira permissions and fails closed.

// SEC-04 (#64): verifies shared ticket authorization integration.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTicketAccessChecker } from '../src/resolvers/ticketAccess.js';

const route = (strings, ...values) =>
  strings.reduce(
    (out, s, i) => out + s + (values[i] ?? ''),
    ''
  );

const context = {
  accountId: 'alice',
  installContext: 'test-installation',
  extension: {
    issue: {
      key: 'PI-1'
    }
  }
};

const issuePath =
  '/rest/api/3/issue/PI-1?fields=summary,description,status,updated';

const permissionPath =
  '/rest/api/3/mypermissions?issueKey=PI-1&permissions=EDIT_ISSUES';

const apiReturning = (respond) => {
  const calls = [];

  return {
    calls,
    asUser: () => ({
      requestJira: async (url) => {
        calls.push(url);
        return respond(url);
      }
    })
  };
};

const visibleIssue = () => ({
  ok: true,
  json: async () => ({
    id: '10001',
    fields: {
      summary: 'Test ticket',
      description: null,
      status: { name: 'Open' },
      updated: '2026-12-20T12:00:00.000Z'
    }
  })
});

const permissions = (edit) => ({
  ok: true,
  json: async () => ({
    permissions: {
      EDIT_ISSUES: {
        havePermission: edit
      }
    }
  })
});

const denied = {
  canView: false,
  canEdit: false
};

// Test 1: Editor has view and edit access.
test('verifies issue visibility and edit permission as the user', async () => {
  const api = apiReturning((url) =>
    url === issuePath ? visibleIssue() : permissions(true)
  );

  const result = await createTicketAccessChecker(api, route)(context);

  assert.deepEqual(result, {
    canView: true,
    canEdit: true
  });

  assert.deepEqual(api.calls, [issuePath, permissionPath]);
});

// Test 2: View-only user cannot edit.
test('view-only users can view but not edit', async () => {
  const api = apiReturning((url) =>
    url === issuePath ? visibleIssue() : permissions(false)
  );

  const result = await createTicketAccessChecker(api, route)(context);

  assert.deepEqual(result, {
    canView: true,
    canEdit: false
  });

  assert.deepEqual(api.calls, [issuePath, permissionPath]);
});

// Test 3: Restricted issue cannot be accessed.
test('denies access when the Jira issue cannot be viewed', async () => {
  const api = apiReturning(() => ({
    ok: false,
    status: 403
  }));

  assert.deepEqual(
    await createTicketAccessChecker(api, route)(context),
    denied
  );

  assert.deepEqual(api.calls, [issuePath]);
});

// Test 4: Edit permission cannot be verified.
test('fails closed when the edit permission request fails', async () => {
  const api = apiReturning((url) =>
    url === issuePath
      ? visibleIssue()
      : { ok: false, status: 403 }
  );

  assert.deepEqual(
    await createTicketAccessChecker(api, route)(context),
    denied
  );

  assert.deepEqual(api.calls, [issuePath, permissionPath]);
});

// Test 5: Network failure.
test('fails closed when Jira requests throw an error', async () => {
  const api = apiReturning(() => {
    throw new Error('network');
  });

  assert.deepEqual(
    await createTicketAccessChecker(api, route)(context),
    denied
  );

  assert.deepEqual(api.calls, [issuePath]);
});

// Test 6: Malformed permission response.
test('denies access when permission data is missing', async () => {
  const api = apiReturning((url) =>
    url === issuePath
      ? visibleIssue()
      : { ok: true, json: async () => ({}) }
  );

  assert.deepEqual(
    await createTicketAccessChecker(api, route)(context),
    denied
  );

  assert.deepEqual(api.calls, [issuePath, permissionPath]);
});

// Test 7: Invalid ticket key.
test('denies invalid ticket keys without contacting Jira', async () => {
  const api = apiReturning(() => visibleIssue());

  const invalidContext = {
    ...context,
    extension: {
      issue: { key: 'bad key' }
    }
  };

  assert.deepEqual(
    await createTicketAccessChecker(api, route)(invalidContext),
    denied
  );

  assert.equal(api.calls.length, 0);
});

// Test 8: Missing installation context.
test('denies access when installation context is missing', async () => {
  const api = apiReturning(() => visibleIssue());

  assert.deepEqual(
    await createTicketAccessChecker(api, route)({
      ...context,
      installContext: undefined
    }),
    denied
  );

  assert.equal(api.calls.length, 0);
});
