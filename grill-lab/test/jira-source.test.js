import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromJiraRead, filterForAI } from '../src/sources/jira-source.js';
import { MAX_CONTENT_CHARS } from '../src/sources/source-record.mjs';

const load = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/jira/${name}.json`, import.meta.url)));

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
  const input = load('readable');
  input.issue.fields.description = 'x'.repeat(MAX_CONTENT_CHARS + 500);
  const r = fromJiraRead(input);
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
