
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
    ticket_key: 'TEST-123'
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-456',
    ticketKey: 'TEST-123'
  };

  const result = checkSessionOwnership(session, identity);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

test('denies access to a session from another Jira ticket', () => {
  const session = {
    owner_account_id: 'user-123',
    site_id: 'site-123',
    ticket_key: 'TEST-123'
  };

  const identity = {
    accountId: 'user-123',
    siteId: 'site-123',
    ticketKey: 'TEST-456'
  };

  const result = checkSessionOwnership(session, identity);

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});
