import test from 'node:test';
import assert from 'node:assert/strict';
import { createSourceRevalidator } from '../src/resolvers/sourceRevalidation.js';

const context = {
  accountId: 'alice',
  cloudId: 'site-1',
  extension: { issue: { key: 'PI-1' } },
};

const identity = {
  accountId: 'alice',
  siteId: 'site-1',
  ticketKey: 'PI-1',
  ownerAccountId: 'alice',
};

test('revalidation passes when there are no associated restricted sources', async () => {
  let listed;
  const revalidate = createSourceRevalidator({
    listSources: async (input) => {
      listed = input;
      return [];
    },
  });

  const result = await revalidate({ context, session: {}, identity, sourceIds: [] });

  assert.equal(result.ok, true);
  assert.equal(result.data.allSourcesVerified, true);
  assert.deepEqual(listed, {
    siteId: 'site-1',
    ticketKey: 'PI-1',
    ownerAccountId: 'alice',
  });
});

test('revalidation fails closed for a source id supplied with the session', async () => {
  const revalidate = createSourceRevalidator({ listSources: async () => [] });

  const result = await revalidate({
    context,
    session: { sourceIds: ['jira-123'] },
    identity,
    sourceIds: [],
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(result.data, undefined);
});

test('revalidation fails closed for a persisted restricted-source association', async () => {
  const revalidate = createSourceRevalidator({
    listSources: async () => [{ id: 'jira-123', type: 'jira' }],
  });

  const result = await revalidate({ context, session: {}, identity, sourceIds: [] });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

test('revalidation fails closed when the association store is unavailable', async () => {
  const revalidate = createSourceRevalidator({
    listSources: async () => { throw new Error('database unavailable'); },
  });

  const result = await revalidate({ context, session: {}, identity, sourceIds: [] });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

test('revalidation fails closed for malformed association data', async () => {
  for (const listed of [null, undefined, 'jira-123']) {
    const revalidate = createSourceRevalidator({ listSources: async () => listed });
    const result = await revalidate({ context, session: {}, identity, sourceIds: [] });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ACCESS_DENIED');
  }
});

test('revalidation fails closed without a trusted association store', async () => {
  const result = await createSourceRevalidator()({ context, session: {}, identity, sourceIds: [] });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

test('revalidation rejects an invalid identity scope before looking up sources', async () => {
  let called = false;
  const revalidate = createSourceRevalidator({
    listSources: async () => { called = true; return []; },
  });

  const result = await revalidate({
    context: { ...context, cloudId: '' },
    session: {},
    identity,
    sourceIds: [],
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(called, false);
});

test('revalidation rejects identity that conflicts with trusted context', async () => {
  const revalidate = createSourceRevalidator({ listSources: async () => [] });

  const result = await revalidate({
    context,
    session: {},
    identity: { ...identity, accountId: 'bob' },
    sourceIds: [],
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

test('revalidation rejects malformed session source associations', async () => {
  const revalidate = createSourceRevalidator({ listSources: async () => [] });

  for (const session of [
    { sourceIds: ['jira-1', 42] },
    { sourceIds: 'jira-1' },
    { associatedSourceIds: [{}] },
  ]) {
    const result = await revalidate({ context, session, identity, sourceIds: [] });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ACCESS_DENIED');
  }
});

test('revalidation rejects conflicting session source associations', async () => {
  const revalidate = createSourceRevalidator({ listSources: async () => [] });

  for (const input of [
    { session: { sourceIds: ['jira-1'], associatedSourceIds: ['jira-2'] }, sourceIds: [] },
    { session: { sourceIds: ['jira-1'] }, sourceIds: ['jira-2'] },
  ]) {
    const result = await revalidate({ context, identity, ...input });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ACCESS_DENIED');
  }
});

test('revalidation rejects malformed persisted source records', async () => {
  for (const listed of [
    [{}],
    [{ id: 'jira-1' }],
    [{ id: '', type: 'jira_issue' }],
    [{ id: 'jira-1', type: 123 }],
  ]) {
    const revalidate = createSourceRevalidator({ listSources: async () => listed });
    const result = await revalidate({ context, session: {}, identity, sourceIds: [] });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ACCESS_DENIED');
  }
});
