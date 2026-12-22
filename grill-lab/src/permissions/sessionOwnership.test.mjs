
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSessionOwnership } from './sessionOwnership.mjs';

test('allows the owner to access their private session', () => {
  const session = {
    session_id: 'session-123',
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123',
    deleted_at: null,
    expires_at: null
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-123',
    ticketKey: 'TEST-123'
  };

  const result = checkSessionOwnership(session, identity);

  assert.deepEqual(result, {
    ok: true,
    data: {
      isOwner: true
    }
  });
});


test('denies access to a session owned by another user', () => {
  const session = {
    session_id: 'session-123',
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123',
    deleted_at: null,
    expires_at: null
  };

  const identity = {
    accountId: 'user-456',
    siteId: 'site-123',
    ticketKey: 'TEST-123'
  };

  const result = checkSessionOwnership(session, identity);

  assert.deepEqual(result, {
    ok: false,
    error: {
      code: 'NOT_FOUND',
      message: 'Session could not be found.',
      retryable: false
    }
  });
});

test('denies access when the session does not exist', () => {
  const identity = {
    accountId: 'user-123',
    siteId: 'site-123',
    ticketKey: 'TEST-123'
  };

  const result = checkSessionOwnership(null, identity);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access when required identity information is missing', () => {
  const session = {
    session_id: 'session-123',
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123'
  };

  const invalidIdentities = [
    null,
    {},
    { siteId: 'site-123', ticketKey: 'TEST-123' },
    { accountId: 'user-123', ticketKey: 'TEST-123' },
    { accountId: 'user-123', siteId: 'site-123' },
    {
      accountId: '',
      siteId: 'site-123',
      ticketKey: 'TEST-123'
    }
  ];

  for (const identity of invalidIdentities) {
    const result = checkSessionOwnership(session, identity);

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'NOT_FOUND');
  }
});

test('returns the same response for missing and unauthorized sessions', () => {
  const session = {
    session_id: 'session-123',
    owner_account_id: 'user-456',
    site_id: 'site-123',
    ticket_key: 'TEST-123'
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-123',
    ticketKey: 'TEST-123'
  };

  const missing = checkSessionOwnership(null, identity);
  const unauthorized = checkSessionOwnership(session, identity);

  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'NOT_FOUND');
  assert.deepEqual(missing, unauthorized);
});


test('denies access to a session from another Jira site', () => {
  const session = {
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123',
    deleted_at: null,
    expires_at: null
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-456',
    ticketKey: 'TEST-123'
  };

  const sameSite = checkSessionOwnership(
    { ...session, site_id: identity.siteId },
    identity
  );
  const result = checkSessionOwnership(session, identity);

  assert.deepEqual(sameSite, { ok: true, data: { isOwner: true } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access to a session from another Jira ticket', () => {
  const session = {
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123',
    deleted_at: null,
    expires_at: null
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-123',
    ticketKey: 'TEST-456'
  };

  const sameTicket = checkSessionOwnership(
    { ...session, ticket_key: identity.ticketKey },
    identity
  );
  const result = checkSessionOwnership(session, identity);

  assert.deepEqual(sameTicket, { ok: true, data: { isOwner: true } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

// Session lifecycle security tests

const lifecycleSession = {
  session_id: 'session-123',
  owner_account_id: 'user-123',
  site_id: 'site-123',
  ticket_key: 'TEST-123',
  deleted_at: null,
  expires_at: null
};

const lifecycleIdentity = {
  accountId: 'user-123',
  siteId: 'site-123',
  ticketKey: 'TEST-123'
};

test('allows an owned session that has not expired', () => {
  const session = {
    ...lifecycleSession,
    expires_at: new Date(Date.now() + 60000).toISOString()
  };

  const result = checkSessionOwnership(
    session, lifecycleIdentity
  );

  assert.equal(result.ok, true);
});

test('denies access to an expired session', () => {
  const session = {
    ...lifecycleSession,
    expires_at: new Date(Date.now() - 60000).toISOString()
  };

  const result = checkSessionOwnership(
    session, lifecycleIdentity
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access when expiration has been reached', () => {
  const session = {
    ...lifecycleSession,
    expires_at: new Date().toISOString()
  };

  const result = checkSessionOwnership(
    session, lifecycleIdentity
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access to a deleted session', () => {
  const session = {
    ...lifecycleSession,
    deleted_at: new Date().toISOString()
  };

  const result = checkSessionOwnership(
    session, lifecycleIdentity
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access when expiration is invalid', () => {
  const invalidValues = [
    'invalid-date',
    '',
    12345,
    {},
    new Date('invalid-date'),
    '2026-02-30 00:00:00.000',
    '2026-02-30T00:00:00.000Z',
    '2099-01-01 00:00:00+00:00',
    '2099-01-01T00:00:00',
    '2099-01-01 24:00:00',
    '2099-13-01 00:00:00',
    '2099-01-01 00:60:00',
    '01/01/2099 00:00:00'
  ];

  for (const expires_at of invalidValues) {
    const result = checkSessionOwnership(
      { ...lifecycleSession, expires_at },
      lifecycleIdentity
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'NOT_FOUND');
  }
});

test('allows valid future SQL UTC DATETIME expiration (db-shaped)', () => {
  const result = checkSessionOwnership(
    { ...lifecycleSession, expires_at: '2099-01-01 00:00:00.000' },
    lifecycleIdentity
  );

  assert.deepEqual(result, { ok: true, data: { isOwner: true } });
});

test('allows valid future SQL UTC DATETIME expiration (domain-shaped)', () => {
  const result = checkSessionOwnership(
    {
      ...lifecycleSession,
      expires_at: undefined,
      expiresAt: '2099-01-01 00:00:00'
    },
    lifecycleIdentity
  );

  assert.deepEqual(result, { ok: true, data: { isOwner: true } });
});

test('allows valid SQL UTC DATETIME with fractional seconds', () => {
  for (const expires_at of ['2099-01-01 00:00:00.1', '2099-01-01 00:00:00.12', '2099-01-01 00:00:00.123']) {
    const result = checkSessionOwnership(
      { ...lifecycleSession, expires_at },
      lifecycleIdentity
    );
    assert.equal(result.ok, true);
  }
});

test('denies expired SQL UTC DATETIME expiration', () => {
  const result = checkSessionOwnership(
    { ...lifecycleSession, expires_at: '2000-01-01 00:00:00.000' },
    lifecycleIdentity
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies another user even when SQL UTC DATETIME expiration is valid', () => {
  const result = checkSessionOwnership(
    { ...lifecycleSession, expires_at: '2099-01-01 00:00:00.000' },
    { ...lifecycleIdentity, accountId: 'user-456' }
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('treats null expiration as non-expiring but missing expiration as invalid', () => {
  const nullExpiration = checkSessionOwnership(
    { ...lifecycleSession, expires_at: null },
    lifecycleIdentity
  );
  const missingExpiration = checkSessionOwnership(
    { ...lifecycleSession, expires_at: undefined },
    lifecycleIdentity
  );

  assert.equal(nullExpiration.ok, true);
  assert.equal(missingExpiration.ok, false);
  assert.equal(missingExpiration.error.code, 'NOT_FOUND');
});

test('denies access when lifecycle fields are missing', () => {
  const sessions = [
    { ...lifecycleSession, deleted_at: undefined },
    { ...lifecycleSession, expires_at: undefined }
  ];

  for (const session of sessions) {
    const result = checkSessionOwnership(
      session, lifecycleIdentity
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'NOT_FOUND');
  }
});

test('expired, deleted and missing sessions share the same response', () => {
  const missing = checkSessionOwnership(
    null, lifecycleIdentity
  );

  const expired = checkSessionOwnership(
    {
      ...lifecycleSession,
      expires_at: new Date(Date.now() - 60000).toISOString()
    },
    lifecycleIdentity
  );

  const deleted = checkSessionOwnership(
    {
      ...lifecycleSession,
      deleted_at: new Date().toISOString()
    },
    lifecycleIdentity
  );

  assert.deepEqual(expired, missing);
  assert.deepEqual(deleted, missing);
});
