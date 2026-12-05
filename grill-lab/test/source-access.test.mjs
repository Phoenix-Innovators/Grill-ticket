import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSources } from '../src/resolvers/source-access.mjs';

const issue = {
  fields: {
    summary: 'Example issue',
    description: document('Example description'),
    status: { name: 'Open' },
    updated: '2026-01-01T00:00:00.000Z',
  },
};
const page = {
  title: 'Example page',
  body: { atlas_doc_format: { value: JSON.stringify(document('Example page body')) } },
};
const context = {
  accountId: 'test-user',
  installContext: 'test-installation',
  extension: { issue: { key: 'TEST-1' } },
};

function document(text) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

function check(overrides = {}, request = {}) {
  return checkSources({ context, ...request }, {
    pageId: '123',
    readIssue: async () => Response.json(issue),
    readLinks: async () => Response.json([]),
    readPage: async () => Response.json(page),
    ...overrides,
  });
}

test('returns the shared source list and keeps Jira link counts separate from files', async () => {
  const calls = [];
  const result = await check({
    readIssue: async (key) => {
      calls.push(['issue', key]);
      return Response.json(issue);
    },
    readLinks: async (key) => {
      calls.push(['links', key]);
      return Response.json([
        { object: { url: 'https://github.com/example/repo/pull/1', title: 'Private link title' } },
        { object: { url: 'https://github.com/example/repo/commit/abc123' } },
        { object: { url: 'https://github.com/example/repo/blob/main/file.js' } },
        { object: { url: 'https://github.com.example.test/example/repo/pull/1' } },
      ]);
    },
    readPage: async (id) => {
      calls.push(['page', id]);
      return Response.json(page);
    },
  }, { payload: {} });

  assert.deepEqual(calls, [['issue', 'TEST-1'], ['links', 'TEST-1'], ['page', '123']]);
  assert.deepEqual(result, { ok: true, data: { sources: [
    { id: 'jira-1', type: 'jira_issue', status: 'verified', data: {
      summary: 'Example issue',
      description: 'Example description',
      status: 'Open',
      updated: issue.fields.updated,
    } },
    { id: 'confluence-1', type: 'confluence_page', status: 'verified',
      data: { title: 'Example page', body: 'Example page body' } },
    { id: 'development-1', type: 'development_links', status: 'verified', data: 2 },
    { id: 'code-1', type: 'repo_file', status: 'not_connected' },
  ] } });
});

test('denied or missing Jira issues produce the same safe contract error', async () => {
  for (const status of [401, 403, 404]) {
    const calls = [];
    const result = await check({
      readIssue: async (key) => {
        calls.push(key);
        return { status, json: () => calls.push('error body read') };
      },
      readLinks: async () => calls.push('links requested'),
      readPage: async () => calls.push('Confluence requested'),
    });
    assert.deepEqual(calls, ['TEST-1']);
    assert.deepEqual(result, { ok: false, error: {
      code: 'ACCESS_DENIED', message: 'Jira issue access could not be confirmed.', retryable: false,
    } });
  }
});

test('denied Confluence and development responses omit identifying metadata', async () => {
  const denied = () => Response.json({ title: 'Restricted', id: '123' }, { status: 403 });
  const result = await check({ readLinks: denied, readPage: denied });
  assert.deepEqual(result.data.sources.slice(1, 3), [
    { id: 'confluence-1', type: 'confluence_page', status: 'unavailable' },
    { id: 'development-1', type: 'development_links', status: 'unavailable' },
  ]);
});

test('transport, rate-limit and malformed response failures are generic', async () => {
  for (const readPage of [
    async () => { throw new Error('Private page URL'); },
    async () => Response.json({ title: 'Private page' }, { status: 429 }),
    async () => Response.json({ title: 'Private page', body: {} }),
  ]) {
    const result = await check({ readPage });
    assert.equal(result.data.sources[0].status, 'verified');
    assert.deepEqual(result.data.sources[1],
      { id: 'confluence-1', type: 'confluence_page', status: 'unavailable' });
  }
});

test('rejects caller-supplied identifiers and requires valid Jira context', async () => {
  const calls = [];
  const reads = {
    readIssue: async (key) => {
      calls.push(key);
      return Response.json(issue);
    },
    readPage: async (id) => calls.push(id),
  };
  const invalidInput = await check(reads, { payload: { issueKey: 'OTHER-1', pageId: '999' } });
  assert.equal(invalidInput.error.code, 'INVALID_INPUT');
  const invalidContext = await check(reads, {
    context: { ...context, extension: { issue: { key: 'TEST-1/../search' } } },
  });
  assert.equal(invalidContext.error.code, 'ACCESS_DENIED');
  const anonymous = await check(reads, { context: { ...context, accountId: undefined } });
  assert.equal(anonymous.error.code, 'ACCESS_DENIED');
  assert.deepEqual(calls, []);

  const result = await check({ ...reads, pageId: '123?get-draft=true' });
  assert.deepEqual(calls, ['TEST-1']);
  assert.equal(result.data.sources[1].status, 'not_checked');
});
