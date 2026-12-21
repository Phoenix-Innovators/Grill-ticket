import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSources, createJiraIssueReader } from '../src/resolvers/source-access.mjs';
import { createSourceRecord, MAX_CONTENT_CHARS } from '../src/sources/source-record.mjs';

const context = {
  accountId: 'test-user',
  installContext: 'test-installation',
  extension: { issue: { key: 'TEST-1' } },
};
const updated = '2026-01-01T00:00:00.000Z';
const document = (...content) => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
const text = (value) => ({ type: 'text', text: value });
const fields = {
  summary: 'Example issue',
  description: document(text('Example description')),
  status: { name: 'Open' },
  updated,
};
const issue = { id: '123', key: 'TEST-1', fields };
const denied = {
  ok: false,
  error: { code: 'ACCESS_DENIED', message: 'Jira issue access could not be confirmed.', retryable: false },
};
const unavailable = {
  ok: false,
  error: { code: 'SOURCE_UNAVAILABLE', message: 'The Jira issue could not be read. Try again.', retryable: true },
};

function setup(respond = () => Response.json(issue)) {
  const calls = [];
  const api = {
    asUser(...args) {
      calls.push(['asUser', ...args]);
      return { requestJira: (path) => {
        calls.push(['requestJira', path]);
        return respond();
      } };
    },
    asApp() {
      calls.push(['asApp']);
      return { requestJira: () => Response.json(issue) };
    },
  };
  const route = ([prefix, suffix], key) => prefix + encodeURIComponent(key) + suffix;
  return { read: createJiraIssueReader(api, route), calls };
}

test('authorized Jira reads request only v1 fields and preserve source version', async () => {
  const { read, calls } = setup();
  assert.deepEqual(await checkSources({ context, payload: {} }, read), {
    ok: true, data: { sources: [{
      id: 'jira-123', type: 'jira_issue', status: 'verified',
      title: 'Example issue', url: undefined, version: updated,
      content: 'Example description', issueStatus: 'Open',
    }] },
  });
  assert.deepEqual(calls, [
    ['asUser'],
    ['requestJira', '/rest/api/3/issue/TEST-1?fields=summary,description,status,updated'],
  ]);
});

test('denied and missing issues share a redacted result without any elevated fallback', async () => {
  for (const status of [401, 403, 404]) {
    let bodyRead = false;
    const { read, calls } = setup(() => ({
      status, ok: false, json: () => {
        bodyRead = true;
        return { fields, privateId: 'restricted' };
      },
    }));
    assert.deepEqual(await read(context), denied);
    assert.equal(bodyRead, false);
    assert.deepEqual(calls.map(([method]) => method), ['asUser', 'requestJira']);
  }
});

test('an absent Forge user grant returns NOT_CONNECTED with no ticket details (#162)', async () => {
  const { read, calls } = setup(() => {
    throw Object.assign(new Error('Private grant detail'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  });
  const result = await read(context);
  assert.deepEqual(result, {
    ok: false,
    error: { code: 'NOT_CONNECTED', message: 'Allow Grill Lab to access Jira to continue.', retryable: false },
  });
  assert.doesNotMatch(JSON.stringify(result), /Private|TEST-1/);
  assert.deepEqual(calls.map(([method]) => method), ['asUser', 'requestJira']);
});

test('invalid Forge context and caller-supplied identity, installation or issue trigger no Jira reads', async () => {
  const { read, calls } = setup();
  for (const badContext of [undefined, { ...context, accountId: '' },
    { ...context, installContext: undefined },
    { ...context, installContext: {} },
    { ...context, extension: { issue: { key: 'TEST-1/../search' } } }]) {
    assert.deepEqual(await checkSources({ context: badContext }, read), denied);
  }
  for (const payload of [{ accountId: 'another-user' }, { installContext: 'another-installation' },
    { issueKey: 'OTHER-2' }, { context }, []]) {
    const result = await checkSources({ context, payload }, read);
    assert.equal(result.error.code, 'INVALID_INPUT');
  }
  assert.deepEqual(calls, []);
});

test('malformed Jira responses produce a generic retryable error', async () => {
  for (const response of [
    () => Response.json({ ...issue, fields: { ...fields, status: null } }),
    () => Response.json({ ...issue, fields: { ...fields, description: 'unexpected' } }),
    () => new Response('Private invalid JSON'),
  ]) {
    assert.deepEqual(await setup(response).read(context), unavailable);
  }
});

test('temporary Jira failures are retryable and expose no upstream details', async () => {
  for (const response of [
    () => Response.json({ title: 'Restricted title' }, { status: 429 }),
    () => Response.json({ description: 'Restricted content' }, { status: 503 }),
    () => { throw new Error('Private upstream URL'); },
  ]) {
    const { read, calls } = setup(response);
    assert.deepEqual(await read(context), unavailable);
    assert.deepEqual(calls.map(([method]) => method), ['asUser', 'requestJira']);
  }
});

test('uses shared normalization, drops Jira metadata outside v1 and ignores rich text attributes', async () => {
  const content = 'x'.repeat(MAX_CONTENT_CHARS + 1);
  const { read } = setup(() => Response.json({
    ...issue,
    fields: {
      ...fields,
      description: document(
        { type: 'mention', attrs: { text: 'Private mention' } },
        { ...text(content), marks: [{ type: 'link', attrs: { href: 'https://example.test/private' } }] },
      ),
      reporter: { emailAddress: 'private@example.test' },
      comment: { comments: [{ body: 'Private comment' }] },
    },
  }));
  const result = await read(context);
  assert.deepEqual(result.data, {
    ...createSourceRecord({
      id: 'jira-123', type: 'jira_issue', status: 'verified',
      title: fields.summary, version: updated, content,
    }),
    issueStatus: 'Open',
  });
  assert.equal(result.data.truncated, true);
});

test('an empty description and absent source version are supported', async () => {
  const { read } = setup(() => Response.json({
    ...issue, fields: { ...fields, description: null, updated: undefined },
  }));
  const result = await read(context);
  assert.equal(result.ok, true);
  assert.equal(result.data.content, '');
  assert.equal(result.data.version, undefined);
});
