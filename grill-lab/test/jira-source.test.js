import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromJiraRead, filterForAI } from '../src/sources/jira-source.js';

const record = () => ({
  id: 'jira-10001', type: 'jira_issue', status: 'verified',
  title: 'Fix login button', version: '2026-12-10T14:02:00.000Z',
  content: 'The login button does nothing on click.', issueStatus: 'To Do',
});
const ok = (data = record()) => ({ ok: true, data });
const failed = (code) => ({ ok: false, error: { code } });

test('a verified record passes through unchanged', () => {
  assert.deepEqual(fromJiraRead(ok()), record());
});

test('a cut record keeps truncated: true', () => {
  assert.equal(fromJiraRead(ok({ ...record(), truncated: true })).truncated, true);
});

test('any failure becomes unavailable with no ticket details', () => {
  for (const code of ['ACCESS_DENIED', 'SOURCE_UNAVAILABLE', 'SOMETHING_NEW']) {
    const r = fromJiraRead(failed(code));
    assert.equal(r.status, 'unavailable');
    assert.equal(r.type, 'jira_issue');
    assert.equal(r.id, undefined);
    assert.equal(r.title, undefined);
    assert.equal(r.content, undefined);
  }
});

test('all failures look the same', () => {
  assert.deepEqual(fromJiraRead(failed('ACCESS_DENIED')), fromJiraRead(failed('SOURCE_UNAVAILABLE')));
});

test('nothing read -> not_checked', () => {
  assert.equal(fromJiraRead(undefined).status, 'not_checked');
});

test('a record with the wrong type or status throws', () => {
  assert.throws(() => fromJiraRead(ok({ ...record(), type: 'confluence_page' })));
  assert.throws(() => fromJiraRead(ok({ ...record(), status: 'unavailable' })));
  assert.throws(() => fromJiraRead({ ok: true }));
});

test('#34 filter only passes allowed fields', () => {
  const out = filterForAI(fromJiraRead(ok()), ['my answer']);
  assert.deepEqual(Object.keys(out).sort(),
    ['description', 'status', 'title', 'truncated', 'userAnswers']);
});

test('#34 filter sends no ticket fields for an unavailable record', () => {
  const out = filterForAI(fromJiraRead(failed('ACCESS_DENIED')), ['my answer']);
  assert.deepEqual(out, { status: 'unavailable', userAnswers: ['my answer'] });
});

test('#34 filter works without user answers', () => {
  assert.deepEqual(filterForAI(fromJiraRead(ok())).userAnswers, []);
});
