import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromJiraRead, filterForAI } from '../src/sources/jira-source.js';
import { MAX_CONTENT_CHARS } from '../src/sources/source-record.mjs';

const load = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/jira/${name}.json`, import.meta.url)));

const withDescription = (description) => {
  const input = load('readable');
  input.issue.fields.description = description;
  return fromJiraRead(input);
};

test('readable ticket -> verified jira_issue record with ID and version', () => {
  const r = fromJiraRead(load('readable'));
  assert.equal(r.type, 'jira_issue');
  assert.equal(r.status, 'verified');
  assert.equal(r.id, '10001');
  assert.equal(r.version, '2026-12-10T14:02:00.000Z');
  assert.equal(r.content, 'The login button does nothing on click.');
  assert.notEqual(r.truncated, true);
});

test('denied -> unavailable with no title, URL or content', () => {
  const r = fromJiraRead(load('denied'));
  assert.equal(r.status, 'unavailable');
  assert.equal(r.title, undefined);
  assert.equal(r.url, undefined);
  assert.equal(r.content, undefined);
});

test('denied and not found look the same', () => {
  const a = fromJiraRead(load('denied'));
  const b = fromJiraRead(load('not-found'));
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  assert.equal(a.status, b.status);
});

test('not connected -> not_connected with no title, URL or content', () => {
  const r = fromJiraRead(load('not-connected'));
  assert.equal(r.status, 'not_connected');
  assert.equal(r.title, undefined);
  assert.equal(r.content, undefined);
});

test('nothing checked -> not_checked', () => {
  assert.equal(fromJiraRead(undefined).status, 'not_checked');
});

test('long description is cut at the shared limit and marked', () => {
  const r = withDescription('x'.repeat(MAX_CONTENT_CHARS + 500));
  assert.equal(r.content.length, MAX_CONTENT_CHARS);
  assert.equal(r.truncated, true);
});

test('#34 filter only passes allowed fields', () => {
  const out = filterForAI(fromJiraRead(load('readable')), ['my answer']);
  assert.deepEqual(Object.keys(out).sort(),
    ['description', 'status', 'title', 'truncated', 'userAnswers']);
  assert.equal(out.id, undefined);
  assert.equal(out.url, undefined);
});

test('exactly 12,000 characters is kept whole and not marked', () => {
  const r = withDescription('x'.repeat(MAX_CONTENT_CHARS));
  assert.equal(r.content.length, MAX_CONTENT_CHARS);
  assert.equal(r.truncated, undefined);
});

test('12,001 characters is cut and marked', () => {
  const r = withDescription('x'.repeat(MAX_CONTENT_CHARS + 1));
  assert.equal(r.content.length, MAX_CONTENT_CHARS);
  assert.equal(r.truncated, true);
});

test('missing description gives empty content, not a crash', () => {
  assert.equal(withDescription(undefined).content, '');
});

test('missing fields does not crash', () => {
  const r = fromJiraRead({ ok: true, issue: { id: '10005', key: 'DEMO-5' } });
  assert.equal(r.status, 'verified');
  assert.equal(r.content, '');
});

test('ADF paragraphs, list items and line breaks stay on separate lines', () => {
  const r = withDescription({ type: 'doc', content: [
    { type: 'paragraph', content: [
      { type: 'text', text: 'First' }, { type: 'hardBreak' },
      { type: 'text', text: 'line two' }, { type: 'text' },
    ] },
    { type: 'bulletList', content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item one' }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item two' }] }] },
    ] },
    { type: 'paragraph' },
  ] });
  assert.equal(r.content, 'First\nline two\nItem one\nItem two\n');
});

test('#34 filter sends no ticket fields for a record that is not verified', () => {
  const out = filterForAI(fromJiraRead(load('denied')), ['my answer']);
  assert.deepEqual(out, { status: 'unavailable', userAnswers: ['my answer'] });
});

test('#34 filter works without user answers', () => {
  assert.deepEqual(filterForAI(fromJiraRead(load('readable'))).userAnswers, []);
});
