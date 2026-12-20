// BE-03a (#165): the ticket access check uses the user's own Jira permissions and fails closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTicketAccessChecker } from '../src/resolvers/ticketAccess.js';

const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (values[i] ?? ''), '');
const context = { accountId: 'alice', extension: { issue: { key: 'PI-1' } } };

const apiReturning = (respond) => {
  const calls = [];
  return {
    calls,
    asUser: () => ({
      requestJira: async (url) => {
        calls.push(url);
        return respond();
      },
    }),
  };
};

const permissions = (browse, edit) => ({
  ok: true,
  json: async () => ({ permissions: { BROWSE_PROJECTS: { havePermission: browse }, EDIT_ISSUES: { havePermission: edit } } }),
});

test('asks Jira as the user for browse and edit permission on this ticket', async () => {
  const api = apiReturning(() => permissions(true, true));
  assert.deepEqual(await createTicketAccessChecker(api, route)(context), { canView: true, canEdit: true });
  assert.match(api.calls[0], /mypermissions\?issueKey=PI-1&permissions=BROWSE_PROJECTS,EDIT_ISSUES/);
});

test('view-only users can view but not edit', async () => {
  const api = apiReturning(() => permissions(true, false));
  assert.deepEqual(await createTicketAccessChecker(api, route)(context), { canView: true, canEdit: false });
});

test('fails closed on errors, bad responses and bad context', async () => {
  const denied = apiReturning(() => ({ ok: false, status: 403 }));
  assert.deepEqual(await createTicketAccessChecker(denied, route)(context), { canView: false, canEdit: false });
  const throws = apiReturning(() => { throw new Error('network'); });
  assert.deepEqual(await createTicketAccessChecker(throws, route)(context), { canView: false, canEdit: false });
  const api = apiReturning(() => permissions(true, true));
  assert.deepEqual(await createTicketAccessChecker(api, route)({ accountId: 'alice', extension: { issue: { key: 'bad key' } } }), { canView: false, canEdit: false });
  assert.equal(api.calls.length, 0);
});
