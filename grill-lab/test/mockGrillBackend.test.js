import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockGrillBackend } from '../src/frontend/mock/mockGrillBackend.js';
import { MOCK_QUESTIONS } from '../src/frontend/mock/mockQuestions.js';

// Keeps saved progress as text, the way a browser does.
const createStorage = () => {
  let saved = null;
  return {
    load: () => JSON.parse(saved),
    save: (state) => {
      saved = JSON.stringify(state);
    },
  };
};

const createBackend = (storage = createStorage()) =>
  createMockGrillBackend({ storage, delayMs: 0, jobMs: 0 });

const startSession = async (call) => {
  const opened = await call('panel.open');
  const started = await call('session.start', { requestId: opened.nextRequestId });
  const { sessionId, jobId } = started.data;
  await call('job.status', { jobId });
  const { data } = await call('session.get', { sessionId });
  return { session: data, requestId: started.nextRequestId };
};

const reload = async (call, session) =>
  (await call('session.get', { sessionId: session.id })).data;

const respond = (call, session, requestId, extra) =>
  call(extra ? 'session.answer' : 'session.skip', {
    sessionId: session.id,
    questionId: session.question.id,
    version: session.version,
    requestId,
    ...extra,
  });

test('shows no session until one is started, then one question', async () => {
  const call = createBackend();
  assert.equal((await call('panel.open')).data.session, null);
  const { session } = await startSession(call);
  assert.equal(session.question.id, 'q1');
  assert.deepEqual(session.answered, []);
});

test('keeps answers exactly as typed and keeps skipped questions', async () => {
  const call = createBackend();
  const first = await startSession(call);
  const text = '  Support agents\n\n- tier 1  ';
  const answered = await respond(call, first.session, first.requestId, { answer: text });
  let session = await reload(call, first.session);
  assert.equal(session.answered[0].answer, text);
  await respond(call, session, answered.nextRequestId);
  session = await reload(call, session);
  assert.equal(session.skipped[0].id, 'q2');
  assert.equal(session.question.id, 'q3');
});

test('repeating a request returns the first result and saves once', async () => {
  const call = createBackend();
  const { session, requestId } = await startSession(call);
  const first = await respond(call, session, requestId, { answer: 'One' });
  const second = await respond(call, session, requestId, { answer: 'One' });
  assert.deepEqual(second, first);
  assert.equal((await reload(call, session)).answered.length, 1);
});

test('restores progress when the panel opens again', async () => {
  const storage = createStorage();
  const call = createBackend(storage);
  const { session, requestId } = await startSession(call);
  await respond(call, session, requestId, { answer: 'Saved' });

  const reopened = createBackend(storage);
  const opened = await reopened('panel.open');
  const restored = await reload(reopened, opened.data.session);
  assert.equal(restored.answered[0].answer, 'Saved');
  assert.equal(restored.question.id, 'q2');
});

test('rejects empty answers and old versions', async () => {
  const call = createBackend();
  const { session, requestId } = await startSession(call);
  const empty = await respond(call, session, requestId, { answer: '  ' });
  assert.equal(empty.error.code, 'INVALID_INPUT');
  const old = await respond(call, { ...session, version: 0 }, requestId, { answer: 'One' });
  assert.equal(old.error.code, 'CONFLICT');
  assert.equal((await reload(call, session)).answered.length, 0);
});

test('a failed save keeps nothing, and the same request works again', async () => {
  const call = createBackend();
  const { session, requestId } = await startSession(call);
  const failed = await respond(call, session, requestId, { answer: 'x #save-failed' });
  assert.equal(failed.error.code, 'SAVE_FAILED');
  assert.equal((await reload(call, session)).answered.length, 0);
  assert.equal((await respond(call, session, requestId, { answer: 'x #save-failed' })).ok, true);
});

test('completes after the last question, with skipped questions still unresolved', async () => {
  const call = createBackend();
  let { session, requestId } = await startSession(call);
  for (let i = 0; i < MOCK_QUESTIONS.length; i += 1) {
    const response = await respond(call, session, requestId, i === 0 ? undefined : { answer: 'Yes' });
    requestId = response.nextRequestId;
    session = await reload(call, session);
  }
  assert.equal(session.status, 'complete');
  assert.equal(session.question, null);
  assert.equal(session.skipped.length, 1);
});

test('Finish completes early and turns the open question into skipped', async () => {
  const call = createBackend();
  const { session, requestId } = await startSession(call);
  const answered = await respond(call, session, requestId, { answer: 'For agents' });
  let current = await reload(call, session);
  assert.equal(current.status, 'active');
  assert.ok(current.question);

  const finished = await call('session.finish', {
    sessionId: current.id,
    version: current.version,
    requestId: answered.nextRequestId,
  });
  assert.equal(finished.ok, true);
  assert.equal(finished.data.status, 'complete');
  current = await reload(call, current);
  assert.equal(current.status, 'complete');
  assert.equal(current.question, null);
  assert.equal(current.answered.length, 1);
  assert.equal(current.skipped.length, 1);
});

test('a pending next-question job after Finish does not reopen the session', async () => {
  let clock = 0;
  const storage = createStorage();
  const call = createMockGrillBackend({ storage, delayMs: 0, jobMs: 1000, now: () => clock });
  const opened = await call('panel.open');
  const started = await call('session.start', { requestId: opened.nextRequestId });
  clock = 1000;
  await call('job.status', { jobId: started.data.jobId });
  let session = (await call('session.get', { sessionId: started.data.sessionId })).data;

  const answered = await call('session.answer', {
    sessionId: session.id,
    questionId: session.question.id,
    version: session.version,
    requestId: started.nextRequestId,
    answer: 'Agents',
  });
  // Finish while the next-question job is still running (clock not advanced).
  const finished = await call('session.finish', {
    sessionId: session.id,
    version: answered.data.version,
    requestId: answered.nextRequestId,
  });
  assert.equal(finished.data.status, 'complete');

  clock = 3000;
  session = (await call('session.get', { sessionId: session.id })).data;
  assert.equal(session.status, 'complete');
  assert.equal(session.question, null);
});

test('Finish with #limit in a saved answer hits the limit once, then works', async () => {
  const call = createBackend();
  const { session, requestId } = await startSession(call);
  const answered = await respond(call, session, requestId, { answer: 'try #limit' });
  let current = await reload(call, session);

  const limited = await call('session.finish', {
    sessionId: current.id,
    version: current.version,
    requestId: answered.nextRequestId,
  });
  assert.equal(limited.error.code, 'AI_LIMIT_REACHED');
  current = await reload(call, current);
  assert.equal(current.status, 'active');

  const finished = await call('session.finish', {
    sessionId: current.id,
    version: current.version,
    requestId: answered.nextRequestId,
  });
  assert.equal(finished.ok, true);
  assert.equal(finished.data.status, 'complete');
});
