// BE-03a (#165), PR 1: Grill session resolvers, with an in-memory store instead of Forge SQL.
import test from 'node:test';
import assert from 'node:assert/strict';

import { setup } from './helpers/fakeSessionBackend.js';

// Starts a session and returns the screen's view of it.
const startSession = async (call) => {
  const started = await call('session.start', { requestId: 'r1' });
  assert.equal(started.ok, true);
  const view = await call('session.get', { sessionId: started.data.sessionId });
  assert.equal(view.ok, true, `session.get failed: ${JSON.stringify(view.error)}`);
  return { started, view: view.data };
};

test('every operation the screen uses is registered', () => {
  const { handlers } = setup();
  for (const name of ['panel.open', 'session.start', 'session.get', 'session.answer', 'session.skip',
    'session.revisit', 'session.pause', 'session.finish', 'job.status', 'criteria.draft', 'criteria.getDraft']) {
    assert.equal(typeof handlers[name], 'function', name);
  }
});

test('panel.open returns canEdit and no session before one is started', async () => {
  const call = setup().as('alice');
  const opened = await call('panel.open');
  assert.deepEqual(opened.data, { canEdit: true, session: null, aiMode: false, aiRealTickets: false });
  assert.ok(opened.nextRequestId);
});

test('start creates a session with a first question and returns sessionId and jobId', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  assert.ok(started.data.sessionId);
  assert.ok(started.data.jobId);
  assert.ok(view.question.text);
  assert.equal(view.status, 'active');
  assert.equal(view.clarity.length, 5);

  const job = await call('job.status', { jobId: started.data.jobId });
  assert.equal(job.data.state, 'succeeded');
  assert.equal(job.data.result.type, 'question');
});

test('start resumes the existing session instead of creating a second one', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const first = await call('session.start', { requestId: 'r1' });
  const second = await call('session.start', { requestId: 'r2' });
  assert.equal(second.data.sessionId, first.data.sessionId);
  assert.equal(store.sessions.size, 1);
});

test('after a reload the user is back on the same question with the same answers and skips', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;
  await call('session.answer', { sessionId, questionId: view.question.id, answer: 'Support agents', version: view.version });
  let now = (await call('session.get', { sessionId })).data;
  await call('session.skip', { sessionId, questionId: now.question.id, version: now.version });
  now = (await call('session.get', { sessionId })).data;

  const opened = await call('panel.open');
  assert.equal(opened.data.session.id, sessionId);
  const reloaded = (await call('session.get', { sessionId: opened.data.session.id })).data;
  assert.deepEqual(reloaded, now);
  assert.equal(reloaded.answered[0].answer, 'Support agents');
  assert.equal(reloaded.skipped.length, 1);
  assert.ok(reloaded.question.why);
});

test('answer and skip return the new version and a jobId, and answering clears its area', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const answered = await call('session.answer', {
    sessionId: started.data.sessionId, questionId: view.question.id, answer: 'Editors', version: view.version,
  });
  assert.equal(answered.data.version, view.version + 1);
  assert.ok(answered.data.jobId);
  const after = (await call('session.get', { sessionId: started.data.sessionId })).data;
  assert.equal(after.clarity.find((c) => c.area === 'goal').state, 'clear');
});

test('a stale version returns CONFLICT and nothing is saved', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const stale = await call('session.answer', {
    sessionId: started.data.sessionId, questionId: view.question.id, answer: 'Editors', version: view.version - 1,
  });
  assert.equal(stale.error.code, 'CONFLICT');
  const after = (await call('session.get', { sessionId: started.data.sessionId })).data;
  assert.equal(after.answered.length, 0);
  assert.equal(after.version, view.version);
});

test('another user cannot read or change the session or its job, and sees NOT_FOUND', async () => {
  const { as } = setup();
  const { started, view } = await startSession(as('alice'));
  const bob = as('bob');
  assert.equal((await bob('session.get', { sessionId: started.data.sessionId })).error.code, 'NOT_FOUND');
  const change = await bob('session.answer', {
    sessionId: started.data.sessionId, questionId: view.question.id, answer: 'x', version: view.version,
  });
  assert.equal(change.error.code, 'NOT_FOUND');
  assert.equal((await bob('job.status', { jobId: started.data.jobId })).error.code, 'NOT_FOUND');
  assert.equal((await bob('session.get', { sessionId: 'does-not-exist' })).error.code, 'NOT_FOUND');
});

test('a session from another ticket is NOT_FOUND', async () => {
  const { as } = setup();
  const { started } = await startSession(as('alice', 'PI-1'));
  const otherTicket = await as('alice', 'PI-2')('session.get', { sessionId: started.data.sessionId });
  assert.equal(otherTicket.error.code, 'NOT_FOUND');
});

test('a user without edit access cannot start, read or change a session', async () => {
  const { as } = setup({ access: (id) => (id === 'viewer' ? { canView: true, canEdit: false } : { canView: true, canEdit: true }) });
  const { started } = await startSession(as('alice'));
  const viewer = as('viewer');
  assert.deepEqual((await viewer('panel.open')).data, { canEdit: false, session: null, aiMode: false, aiRealTickets: false });
  assert.equal((await viewer('session.start', { requestId: 'r1' })).error.code, 'ACCESS_DENIED');
  assert.equal((await viewer('session.get', { sessionId: started.data.sessionId })).error.code, 'ACCESS_DENIED');
});

test('without view access, panel.open returns ACCESS_DENIED', async () => {
  const call = setup({ access: { canView: false, canEdit: false } }).as('alice');
  assert.equal((await call('panel.open')).error.code, 'ACCESS_DENIED');
});

test('answering the last open question completes the session', async () => {
  const call = setup().as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;
  let now = (await call('session.get', { sessionId })).data;
  while (now.question) {
    await call('session.answer', { sessionId, questionId: now.question.id, answer: 'Done', version: now.version });
    now = (await call('session.get', { sessionId })).data;
  }
  assert.equal(now.status, 'complete');
  assert.equal(now.answered.length, 4);
});

test('finish completes the session, turns the open question into skipped, and blocks changes', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const finished = await call('session.finish', { sessionId: started.data.sessionId, version: view.version });
  assert.equal(finished.data.status, 'complete');
  const after = (await call('session.get', { sessionId: started.data.sessionId })).data;
  assert.equal(after.question, null);
  assert.equal(after.skipped.length, 4);
  const blocked = await call('session.skip', { sessionId: started.data.sessionId, questionId: view.question.id, version: after.version });
  assert.equal(blocked.error.code, 'CONFLICT');
});

test('pause keeps the work, and start resumes it', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const paused = await call('session.pause', { sessionId: started.data.sessionId, version: view.version });
  assert.equal(paused.data.status, 'paused');
  const resumed = await call('session.start', { requestId: 'r2' });
  assert.equal(resumed.data.sessionId, started.data.sessionId);
  assert.equal((await call('session.get', { sessionId: started.data.sessionId })).data.status, 'active');
});

test('revisit returns the question and previous answer without changing anything', async () => {
  const call = setup().as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;
  await call('session.answer', { sessionId, questionId: view.question.id, answer: 'Agents', version: view.version });
  const now = (await call('session.get', { sessionId })).data;
  const revisit = await call('session.revisit', { sessionId, questionId: view.question.id, version: now.version });
  assert.equal(revisit.data.previousAnswer, 'Agents');
  assert.equal(revisit.data.version, now.version);
  assert.equal((await call('session.get', { sessionId })).data.version, now.version);
});

test('empty answers are rejected, and unexpected errors never reach the screen', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started, view } = await startSession(call);
  const empty = await call('session.answer', { sessionId: started.data.sessionId, questionId: view.question.id, answer: '  ', version: view.version });
  assert.equal(empty.error.code, 'INVALID_INPUT');

  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  store.getSessionById = async () => { throw new Error('secret ticket text from the database'); };
  try {
    const broken = await call('session.get', { sessionId: started.data.sessionId });
    assert.equal(broken.error.code, 'SAVE_FAILED');
    assert.doesNotMatch(JSON.stringify(broken), /secret/);
    assert.doesNotMatch(logged.join('\n'), /secret/);
  } finally {
    console.error = originalError;
  }
});

// Answers the first question, skips the second, then finishes.
const answerSkipFinish = async (call) => {
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;
  let now = (await call('session.get', { sessionId })).data;
  await call('session.answer', { sessionId, questionId: now.question.id, answer: 'Agents', version: now.version });
  now = (await call('session.get', { sessionId })).data;
  const skippedText = now.question.text;
  await call('session.skip', { sessionId, questionId: now.question.id, version: now.version });
  now = (await call('session.get', { sessionId })).data;
  await call('session.finish', { sessionId, version: now.version });
  return { sessionId, skippedText };
};

test('no draft until criteria.draft runs', async () => {
  const call = setup().as('alice');
  assert.equal((await call('criteria.getDraft')).error.code, 'NOT_FOUND');
});

test('after Finish, criteria.draft saves criteria and open decisions, and getDraft reads them', async () => {
  const { as, drafts } = setup();
  const call = as('alice');
  const { sessionId, skippedText } = await answerSkipFinish(call);

  const drafted = await call('criteria.draft', { sessionId, requestId: 'r9' });
  assert.ok(drafted.data.jobId);
  const job = await call('job.status', { jobId: drafted.data.jobId });
  assert.equal(job.data.state, 'succeeded');
  assert.equal(job.data.result.type, 'criteria_draft');

  const draft = (await call('criteria.getDraft')).data;
  assert.equal(draft.sessionId, sessionId);
  assert.equal(draft.version, 1);
  assert.ok(draft.criteria.length > 0);
  const skipped = draft.openDecisions.find((d) => d.text === skippedText);
  assert.equal(skipped.skipped, true);
  assert.ok(!draft.criteria.some((c) => c.text === skippedText));
  assert.equal(drafts.rows.length, 1);
});

test('drafting again reuses the session\'s draft instead of saving another version', async () => {
  const { as, drafts } = setup();
  const call = as('alice');
  const { sessionId } = await answerSkipFinish(call);
  await call('criteria.draft', { sessionId, requestId: 'r1' });
  const again = await call('criteria.draft', { sessionId, requestId: 'r2' });
  assert.ok(again.data.jobId);
  assert.equal(drafts.rows.length, 1);
  assert.equal((await call('criteria.getDraft')).data.version, 1);
});

test('getDraft reads the draft of the session on screen, not an earlier session', async () => {
  const call = setup().as('alice');
  const first = await answerSkipFinish(call);
  await call('criteria.draft', { sessionId: first.sessionId, requestId: 'r1' });
  const second = await answerSkipFinish(call);
  assert.notEqual(second.sessionId, first.sessionId);
  // The second session has no draft yet, so the first session's draft must not be shown.
  assert.equal((await call('criteria.getDraft')).error.code, 'NOT_FOUND');
  assert.equal((await call('criteria.getDraft', { sessionId: first.sessionId })).data.sessionId, first.sessionId);
  await call('criteria.draft', { sessionId: second.sessionId, requestId: 'r2' });
  assert.equal((await call('criteria.getDraft')).data.sessionId, second.sessionId);
});

test('revisit on a finished session is a read-only look at the question', async () => {
  const call = setup().as('alice');
  const { sessionId, skippedText } = await answerSkipFinish(call);
  const done = (await call('session.get', { sessionId })).data;
  const skipped = done.skipped.find((q) => q.text === skippedText);
  const revisit = await call('session.revisit', { sessionId, questionId: skipped.id, version: done.version });
  assert.equal(revisit.ok, true);
  assert.equal(revisit.data.question.text, skippedText);
  assert.equal(revisit.data.previousAnswer, null);
  const after = (await call('session.get', { sessionId })).data;
  assert.equal(after.version, done.version);
  assert.equal(after.status, 'complete');
  // Answering is still refused on a finished session.
  const answer = await call('session.answer', { sessionId, questionId: skipped.id, answer: 'Late', version: done.version });
  assert.equal(answer.ok, false);
});

test('start recovers a session that was saved without its questions', async () => {
  const { as, store } = setup();
  const call = as('alice');
  store.sessions.set('broken', {
    deletedAt: null,
    expiresAt: null,
    id: 'broken', siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'alice', status: 'active',
    version: 1, currentQuestionId: 'missing', clarity: {}, questions: [],
  });
  const started = await call('session.start', { requestId: 'r1' });
  assert.equal(started.data.sessionId, 'broken');
  const view = (await call('session.get', { sessionId: 'broken' })).data;
  assert.ok(view.question);
  assert.equal(store.sessions.size, 1);
});

test('createSession saves the questions before the session row', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/db/sessionStore.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function createSession'));
  assert.ok(body.indexOf('saveQuestions(') < body.indexOf('INSERT INTO grill_sessions'));
});

test('only the owner can draft or read the criteria', async () => {
  const { as } = setup({ access: (id) => (id === 'viewer' ? { canView: true, canEdit: false } : { canView: true, canEdit: true }) });
  const { sessionId } = await answerSkipFinish(as('alice'));
  await as('alice')('criteria.draft', { sessionId, requestId: 'r1' });

  const bob = as('bob');
  assert.equal((await bob('criteria.draft', { sessionId, requestId: 'r2' })).error.code, 'NOT_FOUND');
  assert.equal((await bob('criteria.getDraft')).error.code, 'NOT_FOUND');

  const viewer = as('viewer');
  assert.equal((await viewer('criteria.draft', { sessionId, requestId: 'r3' })).error.code, 'ACCESS_DENIED');
  assert.equal((await viewer('criteria.getDraft')).error.code, 'NOT_FOUND');
});

test('the store reads Forge SQL update results and string numbers correctly', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/db/sessionStore.js', import.meta.url), 'utf8');
  assert.match(source, /rows\?\.affectedRows/);
  assert.match(source, /version: Number\(row\.version\)/);
});

test('after Finish, panel.open still returns the completed session so results can be drafted', async () => {
  const call = setup().as('alice');
  const { sessionId } = await answerSkipFinish(call);
  const opened = await call('panel.open');
  assert.equal(opened.data.session.id, sessionId);
  assert.equal(opened.data.session.status, 'complete');

  const drafted = await call('criteria.draft', { sessionId: opened.data.session.id, requestId: 'r1' });
  assert.ok(drafted.data.jobId);
  assert.ok((await call('criteria.getDraft')).data.criteria.length > 0);
});

test('after a session is complete, start begins a new one', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { sessionId } = await answerSkipFinish(call);
  const started = await call('session.start', { requestId: 'r2' });
  assert.notEqual(started.data.sessionId, sessionId);
  assert.equal(store.sessions.size, 2);
  assert.equal((await call('panel.open')).data.session.id, started.data.sessionId);
});

// SEC-04: Trusted caller identity validation.

test('denies session start when site identity is missing', async () => {
  const { handlers, store } = setup();

  const result = await handlers['session.start']({
    context: {
      accountId: 'alice',
      extension: { issue: { key: 'PI-1' } }
    },
    payload: { requestId: 'r1' }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(store.sessions.size, 0);
});

test('denies session start when account identity is missing', async () => {
  const { handlers, store } = setup();

  const result = await handlers['session.start']({
    context: {
      cloudId: 'site-1',
      extension: { issue: { key: 'PI-1' } }
    },
    payload: { requestId: 'r1' }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(store.sessions.size, 0);
});

test('denies session start when ticket identity is invalid', async () => {
  const { as, store } = setup();

  const result = await as('alice', 'bad key')(
    'session.start',
    { requestId: 'r1' }
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(store.sessions.size, 0);
});

test('denies panel access when site identity is missing', async () => {
  const { handlers } = setup();

  const result = await handlers['panel.open']({
    context: {
      accountId: 'alice',
      extension: { issue: { key: 'PI-1' } }
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
});

test('denies session start when permissions are not explicit booleans', async () => {
  const { as, store } = setup({
    canEditIssue: async () => ({ ok: true, data: { canEdit: 'true' } })
  });

  const result = await as('alice')(
    'session.start',
    { requestId: 'r1' }
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(store.sessions.size, 0);
});

test('denies session start when permission response is missing or malformed', async () => {
  for (const canEditIssue of [
    async () => null,
    async () => undefined,
    async () => ({}),
    async () => ({ ok: true }),
    async () => ({ ok: true, data: {} }),
    async () => ({ ok: false }),
  ]) {
    const { as, store } = setup({ canEditIssue });
    const result = await as('alice')(
      'session.start',
      { requestId: 'r1' }
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ACCESS_DENIED');
    assert.equal(result.data, undefined);
    assert.equal(store.sessions.size, 0);
  }

  // Preserve legacy fake-helper coverage: missing access fixture is denied.
  const legacy = setup({ access: null }).as('alice');
  const legacyResult = await legacy('session.start', { requestId: 'r1' });
  assert.equal(legacyResult.ok, false);
  assert.equal(legacyResult.error.code, 'ACCESS_DENIED');
  assert.equal(legacyResult.data, undefined);
});

test('default permission helper supports async access callbacks and preserves object behavior', async () => {
  const asyncAllowed = setup({ access: async () => ({ canView: true, canEdit: true }) }).as('alice');
  const started = await asyncAllowed('session.start', { requestId: 'r1' });
  assert.equal(started.ok, true);

  const asyncDenied = setup({ access: async () => ({ canView: true, canEdit: false }) }).as('alice');
  const denied = await asyncDenied('session.start', { requestId: 'r1' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'ACCESS_DENIED');

  const asyncMalformed = setup({ access: async () => ({ canView: true, canEdit: 'true' }) }).as('alice');
  const malformed = await asyncMalformed('session.start', { requestId: 'r1' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.error.code, 'ACCESS_DENIED');

  const syncObject = setup({ access: { canView: true, canEdit: true } }).as('alice');
  const syncStarted = await syncObject('panel.open');
  assert.equal(syncStarted.ok, true);
  assert.equal(syncStarted.data.canEdit, true);
});



// SEC-04: Expired sessions must not expose private content.
test('owner cannot retrieve an expired session', async () => {
  const { as, store } = setup();
  const call = as('alice');

  const started = await call('session.start', {
    requestId: 'r1',
  });

  assert.equal(started.ok, true);

  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).expiresAt =
    new Date(Date.now() - 60000).toISOString();

  const result = await call('session.get', {
    sessionId,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
  assert.equal(result.data, undefined);
});

test('expired session access uses strict UTC boundary semantics across timezones', async () => {
  const RealDate = Date;
  const fixedNow = Date.parse('2026-06-15T12:00:00.000Z');
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(fixedNow);
        return;
      }
      super(...args);
    }
    static now() {
      return fixedNow;
    }
  }
  FixedDate.parse = RealDate.parse;
  FixedDate.UTC = RealDate.UTC;
  globalThis.Date = FixedDate;
  try {
    for (const { offsetMs, expectedOk } of [
      { offsetMs: -1, expectedOk: false }, // now-1ms => expired
      { offsetMs: 0, expectedOk: false },  // now => expired (<= now)
      { offsetMs: 1, expectedOk: true },   // now+1ms => valid
    ]) {
      const { as, store } = setup();
      const call = as('alice');
      const started = await call('session.start', { requestId: `r-${offsetMs}` });
      assert.equal(started.ok, true);
      const sessionId = started.data.sessionId;
      const boundary = new RealDate(fixedNow + offsetMs).toISOString().replace('T', ' ').replace('Z', '');

      store.sessions.get(sessionId).expiresAt = boundary; // SQL UTC DATETIME (no Z)
      const result = await call('session.get', { sessionId });
      assert.equal(result.ok, expectedOk, `offset ${offsetMs}ms should be ${expectedOk ? 'allowed' : 'denied'}`);
      if (!expectedOk) {
        assert.equal(result.error.code, 'NOT_FOUND');
        assert.equal(result.data, undefined);
      } else {
        assert.equal(result.data.id, sessionId);
      }
    }

    // Malformed/ambiguous/non-UTC/missing expiration values remain unavailable.
    for (const expiresAt of [
      'invalid-date',
      '2026-02-30 00:00:00.000',
      '2026-06-15T12:00:01', // missing Z (ambiguous)
      '2026-06-15 12:00:01+00:00',
      '06/15/2026 12:00:01',
      12345,
      {},
      undefined,
    ]) {
      const { as, store } = setup();
      const call = as('alice');
      const started = await call('session.start', { requestId: `r-bad-${String(expiresAt)}` });
      const sessionId = started.data.sessionId;
      store.sessions.get(sessionId).expiresAt = expiresAt;
      const result = await call('session.get', { sessionId });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'NOT_FOUND');
      assert.equal(result.data, undefined);
    }

    // Valid SQL UTC without milliseconds is still accepted (strict UTC shape).
    {
      const { as, store } = setup();
      const call = as('alice');
      const started = await call('session.start', { requestId: 'r-sql-no-ms' });
      const sessionId = started.data.sessionId;
      store.sessions.get(sessionId).expiresAt = '2026-06-15 12:00:01';
      const result = await call('session.get', { sessionId });
      assert.equal(result.ok, true);
    }

    // Explicit null means no expiration.
    {
      const { as, store } = setup();
      const call = as('alice');
      const started = await call('session.start', { requestId: 'r-null-exp' });
      const sessionId = started.data.sessionId;
      store.sessions.get(sessionId).expiresAt = null;
      const result = await call('session.get', { sessionId });
      assert.equal(result.ok, true);
    }
  } finally {
    globalThis.Date = RealDate;
  }
});



// SEC-04: Deleted sessions must not expose private content.
test('owner cannot retrieve a deleted session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).deletedAt =
    new Date().toISOString();

  const result = await call('session.get', { sessionId });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
  assert.equal(result.data, undefined);
});

test('owner cannot modify an expired session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).expiresAt =
    new Date(Date.now() - 60000).toISOString();

  const before = JSON.stringify(store.sessions.get(sessionId));

  const result = await call('session.answer', {
    sessionId,
    questionId: view.question.id,
    answer: 'Unauthorized change',
    version: view.version
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
  assert.equal(JSON.stringify(store.sessions.get(sessionId)), before);
});

test('owner cannot modify a deleted session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).deletedAt =
    new Date().toISOString();

  const before = JSON.stringify(store.sessions.get(sessionId));

  const result = await call('session.answer', {
    sessionId,
    questionId: view.question.id,
    answer: 'Unauthorized change',
    version: view.version
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
  assert.equal(JSON.stringify(store.sessions.get(sessionId)), before);
});

test('panel does not expose an expired session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);

  store.sessions.get(started.data.sessionId).expiresAt =
    new Date(Date.now() - 60000).toISOString();

  const result = await call('panel.open');

  assert.equal(result.ok, true);
  assert.equal(result.data.session, null);
});

test('panel does not expose a deleted session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);

  store.sessions.get(started.data.sessionId).deletedAt =
    new Date().toISOString();

  const result = await call('panel.open');

  assert.equal(result.ok, true);
  assert.equal(result.data.session, null);
});

test('starting after expiration creates a new session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const oldId = started.data.sessionId;

  store.sessions.get(oldId).expiresAt =
    new Date(Date.now() - 60000).toISOString();

  const result = await call('session.start', {
    requestId: 'r2'
  });

  assert.equal(result.ok, true);
  assert.notEqual(result.data.sessionId, oldId);
});

test('starting after deletion creates a new session', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const oldId = started.data.sessionId;

  store.sessions.get(oldId).deletedAt =
    new Date().toISOString();

  const result = await call('session.start', {
    requestId: 'r2'
  });

  assert.equal(result.ok, true);
  assert.notEqual(result.data.sessionId, oldId);
});

test('owner can retrieve a session with a future expiration date', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).expiresAt =
    new Date(Date.now() + 3600000).toISOString();

  const result = await call('session.get', { sessionId });

  assert.equal(result.ok, true);
  assert.ok(result.data.question);
});

test('owner can retrieve and modify a session with SQL UTC DATETIME expiration', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).expiresAt = '2099-01-01 00:00:00.000';

  const read = await call('session.get', { sessionId });
  assert.equal(read.ok, true);
  assert.ok(read.data.question);

  const answered = await call('session.answer', {
    sessionId,
    questionId: view.question.id,
    answer: 'A',
    version: view.version,
  });

  assert.equal(answered.ok, true);
  assert.equal(answered.data.version, view.version + 1);
});

test('owner cannot retrieve a session with expired SQL UTC DATETIME expiration', async () => {
  const { as, store } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;

  store.sessions.get(sessionId).expiresAt = '2000-01-01 00:00:00.000';

  const result = await call('session.get', { sessionId });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_FOUND');
});

// SEC-04: runtime restricted-source revalidation and protected draft/job access.

const securedSetup = ({ permission = { ok: true, data: { canEdit: true } }, revalidateSources } = {}) => {
  let canEditIssueCalls = 0;
  let sourceChecks = 0;
  const canEditIssue = async () => {
    canEditIssueCalls += 1;
    return typeof permission === 'function' ? permission() : permission;
  };
  const revalidator = revalidateSources || (async () => {
    sourceChecks += 1;
    return { ok: true, data: { allSourcesVerified: true } };
  });
  const result = setup({ canEditIssue, revalidateSources: revalidator });
  return {
    ...result,
    stats: () => ({ canEditIssueCalls, sourceChecks }),
  };
};

test('session.get, session.answer and criteria.getDraft recheck Jira permission and restricted sources', async () => {
  const { as, stats } = securedSetup();
  const call = as('alice');
  const { started, view } = await startSession(call);
  const sessionId = started.data.sessionId;

  const beforeGet = stats();
  const got = await call('session.get', { sessionId });
  const afterGet = stats();
  assert.equal(got.ok, true);
  assert.equal(got.data.id, sessionId);
  assert.equal(afterGet.canEditIssueCalls, beforeGet.canEditIssueCalls + 1);
  assert.equal(afterGet.sourceChecks, beforeGet.sourceChecks + 1);

  const beforeAnswer = stats();
  const answered = await call('session.answer', {
    sessionId,
    questionId: view.question.id,
    answer: 'Yes',
    version: view.version,
  });
  const afterAnswer = stats();
  assert.equal(answered.ok, true);
  assert.equal(answered.data.version, view.version + 1);
  assert.equal(afterAnswer.canEditIssueCalls, beforeAnswer.canEditIssueCalls + 1);
  assert.equal(afterAnswer.sourceChecks, beforeAnswer.sourceChecks + 1);

  const drafted = await call('criteria.draft', { sessionId, requestId: 'r-draft' });
  assert.equal(drafted.ok, true);
  assert.ok(drafted.data.jobId);

  const beforeDraftRead = stats();
  const draft = await call('criteria.getDraft', { sessionId });
  const afterDraftRead = stats();
  assert.equal(draft.ok, true);
  assert.equal(draft.data.sessionId, sessionId);
  assert.deepEqual(draft.data.criteria, [
    { id: 'c1', text: 'The user can request a model recommendation from the ticket.', sourceIds: [] },
    { id: 'c2', text: 'The app explains the recommendation using capability and cost information.', sourceIds: [] },
    { id: 'c3', text: 'When information is missing, the app names the gap instead of inventing a reason.', sourceIds: [] },
  ]);
  assert.deepEqual(draft.data.openDecisions, [{ id: 'd1', text: 'Decide how to handle unavailable models.' }]);
  assert.equal(afterDraftRead.canEditIssueCalls, beforeDraftRead.canEditIssueCalls + 1);
  assert.equal(afterDraftRead.sourceChecks, beforeDraftRead.sourceChecks + 1);
});

test('revoked Jira access blocks reads and writes after a session was started', async () => {
  let allowed = true;
  const { as } = securedSetup({ permission: () => ({
    ok: true,
    data: { canEdit: allowed },
  }) });
  const call = as('alice');
  const { started, view } = await startSession(call);
  const originalVersion = (await call('session.get', { sessionId: started.data.sessionId })).data.version;
  allowed = false;

  assert.equal((await call('session.get', { sessionId: started.data.sessionId })).error.code, 'ACCESS_DENIED');
  const changed = await call('session.answer', {
    sessionId: started.data.sessionId,
    questionId: view.question.id,
    answer: 'secret answer',
    version: originalVersion,
  });
  assert.equal(changed.error.code, 'ACCESS_DENIED');
  assert.equal(changed.data, undefined);
  assert.equal((await call('criteria.draft', { sessionId: started.data.sessionId })).error.code, 'ACCESS_DENIED');
  assert.equal((await call('criteria.getDraft', { sessionId: started.data.sessionId })).error.code, 'ACCESS_DENIED');
  assert.equal((await call('job.status', { jobId: started.data.jobId })).error.code, 'ACCESS_DENIED');

  allowed = true;
  const unchanged = (await call('session.get', { sessionId: started.data.sessionId })).data;
  assert.equal(unchanged.version, originalVersion);
  assert.equal(unchanged.answered.length, 0);
});

test('restricted-source revalidation failure blocks protected operations without changes', async () => {
  let verify = true;
  const { as, drafts } = securedSetup({
    revalidateSources: async () => ({
      ok: verify,
      data: verify ? { allSourcesVerified: true } : undefined,
      error: verify ? undefined : { code: 'ACCESS_DENIED' },
    }),
  });
  const call = as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;
  const originalVersion = (await call('session.get', { sessionId })).data.version;

  const drafted = await call('criteria.draft', { sessionId, requestId: 'r-draft' });
  assert.equal(drafted.ok, true);
  const beforeDenied = await call('criteria.getDraft', { sessionId });
  assert.equal(beforeDenied.ok, true);
  assert.equal(beforeDenied.data.sessionId, sessionId);
  assert.deepEqual(beforeDenied.data.criteria, [
    { id: 'c1', text: 'The user can request a model recommendation from the ticket.', sourceIds: [] },
    { id: 'c2', text: 'The app explains the recommendation using capability and cost information.', sourceIds: [] },
    { id: 'c3', text: 'When information is missing, the app names the gap instead of inventing a reason.', sourceIds: [] },
  ]);
  assert.deepEqual(beforeDenied.data.openDecisions, [{ id: 'd1', text: 'Decide how to handle unavailable models.' }]);

  verify = false;

  const blocked = await call('criteria.draft', { sessionId });
  assert.equal(blocked.error.code, 'ACCESS_DENIED');
  assert.equal(blocked.data, undefined);
  assert.equal((await call('session.get', { sessionId })).error.code, 'ACCESS_DENIED');

  const deniedDraft = await call('criteria.getDraft', { sessionId });
  assert.equal(deniedDraft.ok, false);
  assert.equal(deniedDraft.error.code, 'ACCESS_DENIED');
  assert.equal(deniedDraft.data, undefined);
  assert.equal('criteria' in deniedDraft, false);
  assert.equal('openDecisions' in deniedDraft, false);
  assert.equal('sessionId' in deniedDraft, false);

  assert.equal((await call('job.status', { jobId: started.data.jobId })).error.code, 'ACCESS_DENIED');
  assert.equal(drafts.rows.length, 1);

  verify = true;
  const restored = await call('criteria.getDraft', { sessionId });
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.data, beforeDenied.data);
  assert.equal((await call('session.get', { sessionId })).data.version, originalVersion);
  assert.equal(drafts.rows.length, 1);
});

test('cross-site, cross-ticket and cross-owner draft and job access returns NOT_FOUND', async () => {
  const { as, handlers } = setup();
  const { started } = await startSession(as('alice'));
  const sessionId = started.data.sessionId;
  const drafted = await as('alice')('criteria.draft', { sessionId, requestId: 'r1' });
  assert.equal(drafted.ok, true);

  const otherSite = (operation, payload) => handlers[operation]({
    context: { accountId: 'alice', cloudId: 'site-2', extension: { issue: { key: 'PI-1' } } },
    payload,
  });
  const otherTicket = as('alice', 'PI-2');
  const otherOwner = as('bob');

  for (const call of [otherSite, otherTicket, otherOwner]) {
    assert.equal((await call('criteria.getDraft', { sessionId })).error.code, 'NOT_FOUND');
    assert.equal((await call('criteria.draft', { sessionId })).error.code, 'NOT_FOUND');
    assert.equal((await call('job.status', { jobId: started.data.jobId })).error.code, 'NOT_FOUND');
  }

  const draftJob = drafted.data.jobId;
  assert.equal((await otherSite('job.status', { jobId: draftJob })).error.code, 'NOT_FOUND');
  assert.equal((await otherTicket('job.status', { jobId: draftJob })).error.code, 'NOT_FOUND');
  assert.equal((await otherOwner('job.status', { jobId: draftJob })).error.code, 'NOT_FOUND');
});

test('expired or deleted parent session blocks draft and job access', async () => {
  const { as, store, drafts } = setup();
  const call = as('alice');
  const { started } = await startSession(call);
  const sessionId = started.data.sessionId;
  await call('criteria.draft', { sessionId, requestId: 'r1' });

  store.sessions.get(sessionId).expiresAt = new Date(Date.now() - 1000).toISOString();
  assert.equal((await call('criteria.getDraft', { sessionId })).error.code, 'NOT_FOUND');
  assert.equal((await call('criteria.draft', { sessionId })).error.code, 'NOT_FOUND');
  assert.equal((await call('job.status', { jobId: started.data.jobId })).error.code, 'NOT_FOUND');
  assert.equal(drafts.rows.length, 1);

  store.sessions.get(sessionId).expiresAt = null;
  store.sessions.get(sessionId).deletedAt = new Date().toISOString();
  assert.equal((await call('criteria.getDraft', { sessionId })).error.code, 'NOT_FOUND');
  assert.equal((await call('criteria.draft', { sessionId })).error.code, 'NOT_FOUND');
  assert.equal((await call('job.status', { jobId: started.data.jobId })).error.code, 'NOT_FOUND');
  assert.equal(drafts.rows.length, 1);
});

test('malformed trusted context blocks job and draft operations before data access', async () => {
  const { handlers, store, jobs, drafts } = setup();
  const counts = {
    findActiveOrPausedSession: 0,
    findLatestSession: 0,
    getSessionById: 0,
    createSession: 0,
    updateSessionWithVersion: 0,
    getJob: 0,
    createSucceededJob: 0,
    saveDraft: 0,
    getLatestDraft: 0,
  };
  for (const name of ['findActiveOrPausedSession', 'findLatestSession', 'getSessionById', 'createSession', 'updateSessionWithVersion']) {
    const original = store[name].bind(store);
    store[name] = async (...args) => { counts[name] += 1; return original(...args); };
  }
  for (const name of ['getJob', 'createSucceededJob']) {
    const original = jobs[name].bind(jobs);
    jobs[name] = async (...args) => { counts[name] += 1; return original(...args); };
  }
  for (const name of ['saveDraft', 'getLatestDraft']) {
    const original = drafts[name].bind(drafts);
    drafts[name] = async (...args) => { counts[name] += 1; return original(...args); };
  }

  const badContexts = [
    { accountId: 'alice', cloudId: '', extension: { issue: { key: 'PI-1' } } },
    { cloudId: 'site-1', extension: { issue: { key: 'PI-1' } } },
    { accountId: 'alice', cloudId: 'site-1', extension: { issue: { key: 'PI-1/../search' } } },
  ];

  for (const context of badContexts) {
    for (const operation of ['job.status', 'criteria.getDraft', 'criteria.draft']) {
      const result = await handlers[operation]({ context, payload: { jobId: 'id-1', sessionId: 'id-1' } });
      assert.equal(result.error.code, 'ACCESS_DENIED');
      assert.equal(result.data, undefined);
      assert.deepEqual(counts, {
        findActiveOrPausedSession: 0,
        findLatestSession: 0,
        getSessionById: 0,
        createSession: 0,
        updateSessionWithVersion: 0,
        getJob: 0,
        createSucceededJob: 0,
        saveDraft: 0,
        getLatestDraft: 0,
      });
    }
  }
  assert.equal(store.sessions.size, 0);
  assert.equal(jobs.jobs.size, 0);
  assert.equal(drafts.rows.length, 0);
});

test('missing authorization dependencies deny session access and block changes', async () => {
  const dependencies = [
    [null, null],
    [async () => ({ ok: true, data: { canEdit: true } }), null],
    [null, async () => ({ ok: true, data: { allSourcesVerified: true } })],
    [{}, {}],
  ];

  for (const [canEditIssue, revalidateSources] of dependencies) {
    const { as, store } = setup({ canEditIssue, revalidateSources });
    const sessionId = 'guarded-session';
    await store.createSession({
      sessionId,
      siteId: 'site-1',
      ticketKey: 'PI-1',
      ownerAccountId: 'alice',
      status: 'active',
      version: 1,
      questions: [{ id: 'guarded-q1', ordinal: 0, text: 'Question?', why: '', state: 'unanswered' }],
    });

    const read = await as('alice')('session.get', { sessionId });
    assert.equal(read.error.code, 'ACCESS_DENIED');
    assert.equal(read.data, undefined);

    const changed = await as('alice')('session.answer', {
      sessionId,
      questionId: 'guarded-q1',
      answer: 'must not be saved',
      version: 1,
    });
    assert.equal(changed.error.code, 'ACCESS_DENIED');
    assert.equal(changed.data, undefined);
    assert.equal(store.sessions.get(sessionId).version, 1);
    assert.equal(store.sessions.get(sessionId).questions[0].state, 'unanswered');
  }
});

test('panel.open does not expose saved session metadata when sources cannot be verified', async () => {
  const { as, store } = setup({
    revalidateSources: async () => ({ ok: false, error: { code: 'ACCESS_DENIED' } }),
  });
  await store.createSession({
    sessionId: 'panel-session',
    siteId: 'site-1',
    ticketKey: 'PI-1',
    ownerAccountId: 'alice',
    status: 'active',
    version: 1,
    questions: [],
  });

  const result = await as('alice')('panel.open');
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(result.data, undefined);
});

test('session.start fails closed before creating a session when sources cannot be verified', async () => {
  const { as, store } = setup({
    revalidateSources: async () => ({ ok: false, error: { code: 'ACCESS_DENIED' } }),
  });

  const result = await as('alice')('session.start', { requestId: 'r1' });
  assert.equal(result.error.code, 'ACCESS_DENIED');
  assert.equal(result.data, undefined);
  assert.equal(store.sessions.size, 0);
});
