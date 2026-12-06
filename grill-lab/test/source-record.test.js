import assert from 'node:assert/strict';
import test from 'node:test';
import { createSourceRecord, MAX_CONTENT_CHARS } from '../src/sources/source-record.mjs';

test('a verified source keeps all seven fields', () => {
  const record = createSourceRecord({
    id: 'jira-1',
    type: 'jira_issue',
    status: 'verified',
    title: 'Example ticket',
    url: 'https://example.test/browse/TEST-1',
    version: '2026-01-01T00:00:00.000Z',
    content: 'Example description',
  });
  assert.deepEqual(record, {
    id: 'jira-1',
    type: 'jira_issue',
    status: 'verified',
    title: 'Example ticket',
    url: 'https://example.test/browse/TEST-1',
    version: '2026-01-01T00:00:00.000Z',
    content: 'Example description',
  });
});

test('an unavailable source keeps only id, type and status', () => {
  const record = createSourceRecord({
    id: 'confluence-1',
    type: 'confluence_page',
    status: 'unavailable',
    title: 'Restricted page',
    url: 'https://example.test/wiki/pages/123',
    version: '7',
    content: 'Restricted text',
  });
  assert.deepEqual(record, {
    id: 'confluence-1',
    type: 'confluence_page',
    status: 'unavailable',
  });
});

test('an unknown type or status throws an error', () => {
  assert.throws(
    () => createSourceRecord({ id: 'x-1', type: 'made_up', status: 'verified' }),
    /Unknown source type/,
  );
  assert.throws(
    () => createSourceRecord({ id: 'jira-1', type: 'jira_issue', status: 'made_up' }),
    /Unknown source status/,
  );
});

test('content over the limit is cut and marked truncated', () => {
  const longText = 'a'.repeat(MAX_CONTENT_CHARS + 5);
  const record = createSourceRecord({
    id: 'confluence-1',
    type: 'confluence_page',
    status: 'verified',
    title: 'Example page',
    url: 'https://example.test/wiki/pages/123',
    version: '7',
    content: longText,
  });
  assert.equal(record.content.length, MAX_CONTENT_CHARS);
  assert.equal(record.truncated, true);
});
