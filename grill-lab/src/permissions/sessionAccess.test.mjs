
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionAccessChecker } from './sessionAccess.mjs';

const context = {
  accountId: 'user-123',
  cloudId: 'site-123',
  installContext: 'test-installation',
  extension: {
    issue: {
      key: 'TEST-123'
    }
  }
};


const identity = {
  accountId: 'user-123',
  siteId: 'site-123',
  ticketKey: 'TEST-123'
};

const session = {
  session_id: 'session-123',
  owner_account_id: 'user-123',
  site_id: 'site-123',
  ticket_key: 'TEST-123',
  deleted_at: null,
  expires_at: null
};


const allowEdit = async () => ({
  ok: true,
  data: { canEdit: true }
});

const allowSources = async () => ({
  ok: true,
  data: { allSourcesVerified: true }
});

// Test 1: All security checks pass.
test('allows access when all security checks pass', async () => {
  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit,
    revalidateSources: allowSources
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.deepEqual(result, {
    ok: true,
    data: { canAccess: true }
  });
});

// Test 2: Ticket access has been revoked.
test('denies access when Jira edit permission is revoked', async () => {
  let sourceChecks = 0;

  const checkAccess = createSessionAccessChecker({
    canEditIssue: async () => ({
      ok: false,
      error: { code: 'ACCESS_DENIED' }
    }),
    revalidateSources: async () => {
      sourceChecks++;
      return allowSources();
    }
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(sourceChecks, 0);
});

// Test 3: Restricted-source access has been revoked.
test('denies access when source authorization is revoked', async () => {
  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit,
    revalidateSources: async () => ({
      ok: false,
      error: { code: 'ACCESS_DENIED' }
    })
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

// Test 4: Another user owns the session.
test('denies access to another users private session', async () => {
  let sourceChecks = 0;

  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit,
    revalidateSources: async () => {
      sourceChecks++;
      return allowSources();
    }
  });

  const result = await checkAccess({
    context,
    identity,
    session: {
      ...session,
      owner_account_id: 'user-456'
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
  assert.equal(sourceChecks, 0);
});

// Test 5: Caller identity does not match.
test('denies access when authenticated identity does not match', async () => {
  let permissionChecks = 0;

  const checkAccess = createSessionAccessChecker({
    canEditIssue: async () => {
      permissionChecks++;
      return allowEdit();
    },
    revalidateSources: allowSources
  });

  const result = await checkAccess({
    context,
    session,
    identity: {
      ...identity,
      accountId: 'user-456'
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(permissionChecks, 0);
});

// Test 6: Required security dependency is missing.
test('denies access when source revalidator is missing', async () => {
  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

// Test 7: Source verification returns incomplete data.
test('denies access when source verification is incomplete', async () => {
  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit,
    revalidateSources: async () => ({
      ok: true,
      data: {}
    })
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

// Test 8: Unexpected authorization error.
test('fails closed when source verification throws an error', async () => {
  const checkAccess = createSessionAccessChecker({
    canEditIssue: allowEdit,
    revalidateSources: async () => {
      throw new Error('Internal source verification failure');
    }
  });

  const result = await checkAccess({
    context, session, identity
  });

  assert.deepEqual(result, {
    ok: false,
    error: {
      code: 'ACCESS_DENIED',
      message: 'Session access could not be confirmed.',
      retryable: false
    }
  });
});

// Test 9: Permissions change between visits.
test('rechecks Jira permissions on every session access', async () => {
  let hasEditAccess = true;
  let permissionChecks = 0;

  const checkAccess = createSessionAccessChecker({
    canEditIssue: async () => {
      permissionChecks++;

      return {
        ok: true,
        data: { canEdit: hasEditAccess }
      };
    },
    revalidateSources: allowSources
  });

  const firstVisit = await checkAccess({
    context, session, identity
  });

  assert.equal(firstVisit.ok, true);

  // Simulate an administrator revoking edit access.
  hasEditAccess = false;

  const secondVisit = await checkAccess({
    context, session, identity
  });

  assert.equal(secondVisit.ok, false);
  assert.equal(secondVisit.error.code, 'ACCESS_DENIED');
  assert.equal(permissionChecks, 2);
});
