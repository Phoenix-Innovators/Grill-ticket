// #118: the Grill session screen on the live backend.
// The screen hooks run against the real BE-03a resolvers (src/resolvers/session.js), wired the same
// way as the panel (src/frontend/createCall.js). Only Forge SQL is replaced, by in-memory stores.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { createCall } from '../src/frontend/createCall.js';
import { useCriteriaResults } from '../src/frontend/criteria-results/useCriteriaResults.js';
import { useGrillSession } from '../src/frontend/grill-session/useGrillSession.js';
import { setup } from './helpers/fakeSessionBackend.js';

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Runs a hook inside a tiny component and returns a function that reads its latest result.
const renderHook = async (useHook) => {
  let latest;
  const Probe = () => {
    latest = useHook();
    return null;
  };
  await act(async () => {
    TestRenderer.create(React.createElement(Probe));
  });
  return () => latest;
};

// Lets pending promises and timers finish.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)));

const memoryStorage = () => {
  let saved = null;
  return { load: () => saved, save: (state) => { saved = JSON.parse(JSON.stringify(state)); } };
};

const context = (accountId) => ({ accountId, extension: { issue: { id: '10001', key: 'PI-1' } } });

// A "live" panel: every call goes through createCall to the resolvers, and each one is recorded.
const livePanel = (backend, accountId = 'alice') => {
  const calls = [];
  const resolve = backend.as(accountId);
  const invoke = (operation, payload) => {
    calls.push(operation);
    return resolve(operation, payload);
  };
  const call = createCall(context(accountId), { useMock: false, invoke, createStorage: memoryStorage });
  return { call, calls };
};

const openGrill = async (panel) => {
  const grill = await renderHook(() => useGrillSession(panel.call, { pollMs: 0 }));
  await settle();
  return grill;
};

test('live mode sends Grill session and results operations to the resolvers, and keeps guidance on the mock', async () => {
  const sent = [];
  const invoke = async (operation) => {
    sent.push(operation);
    return { ok: true, data: {} };
  };
  const call = createCall(context('alice'), { useMock: false, invoke, createStorage: memoryStorage });
  for (const operation of ['panel.open', 'session.start', 'session.get', 'session.answer', 'session.finish',
    'criteria.draft', 'criteria.getDraft']) {
    await call(operation, {});
  }
  await call('job.status', { jobId: 'job-from-a-resolver' });
  assert.deepEqual(sent, ['panel.open', 'session.start', 'session.get', 'session.answer', 'session.finish',
    'criteria.draft', 'criteria.getDraft', 'job.status']);

  await call('guidance.get', {});
  assert.equal(sent.includes('guidance.get'), false);
});

test('mock mode never calls the resolvers', async () => {
  const sent = [];
  const call = createCall(context('alice'), {
    useMock: true,
    invoke: async (operation) => { sent.push(operation); return { ok: true, data: {} }; },
    createStorage: memoryStorage,
  });
  await call('panel.open');
  assert.deepEqual(sent, []);
});

test('end to end: start, answer, skip, reload, and Finish, with no mock data', async () => {
  const backend = setup();
  const grill = await openGrill(livePanel(backend));
  assert.equal(grill().phase, 'ready');
  assert.equal(grill().canEdit, true);

  await act(() => grill().start());
  const first = grill().activeQuestion;
  assert.ok(first.text);
  assert.ok(first.why, 'each question carries its why');

  await act(() => grill().answer('Support agents'));
  assert.equal(grill().error, null);
  assert.equal(grill().notice, 'Answer saved.');
  await act(() => grill().skip());

  // A reload is a new panel: the same saved session comes back from the resolvers.
  const reloaded = await openGrill(livePanel(backend));
  const saved = reloaded().session;
  assert.equal(saved.answered.length, 1);
  // The answer stays paired with the question that was on screen.
  assert.deepEqual(saved.answered[0], { id: first.id, text: first.text, answer: 'Support agents' });
  assert.equal(saved.skipped.length, 1);

  await act(() => reloaded().start());
  let completed = false;
  await act(() => reloaded().finish(() => { completed = true; }));
  assert.equal(completed, true);
  assert.equal(reloaded().session.status, 'complete');

  const afterFinish = await openGrill(livePanel(backend));
  assert.equal(afterFinish().session.status, 'complete');
});

test('two panels on one ticket cannot overwrite each other\'s answers', async () => {
  const backend = setup();
  const tabA = await openGrill(livePanel(backend));
  await act(() => tabA().start());
  const tabB = await openGrill(livePanel(backend));
  await act(() => tabB().start());
  const question = tabA().activeQuestion;
  assert.equal(tabB().activeQuestion.id, question.id);

  await act(() => tabA().answer('From tab A'));
  tabB().setDraft(question.id, 'From tab B');
  await act(() => tabB().answer('From tab B'));

  // Tab B is told the session changed. Nothing was saved, and its text is still there.
  assert.equal(tabB().error.code, 'CONFLICT');
  assert.equal(tabB().notice, '');
  assert.equal(tabB().drafts[question.id], 'From tab B');
  const stored = [...backend.store.sessions.values()][0].questions.find((q) => q.id === question.id);
  assert.equal(stored.answer, 'From tab A');

  // Load latest shows tab A's answer.
  await act(() => tabB().refresh());
  assert.equal(tabB().error, null);
  assert.equal(tabB().session.answered[0].answer, 'From tab A');
});

test('reloading and Check again read saved work without starting jobs', async () => {
  const backend = setup();
  const grill = await openGrill(livePanel(backend));
  await act(() => grill().start());
  await act(() => grill().answer('An answer'));
  const jobsBefore = backend.jobs.jobs.size;

  const panel = livePanel(backend);
  const reloaded = await openGrill(panel);
  await act(() => reloaded().refresh());
  await act(() => reloaded().refresh());
  assert.deepEqual(panel.calls, ['panel.open', 'session.get', 'session.get', 'session.get']);
  assert.equal(backend.jobs.jobs.size, jobsBefore);
});

test('only people with edit access can start or change a session', async () => {
  const backend = setup({ access: (accountId) => ({ canView: true, canEdit: accountId === 'alice' }) });
  const owner = await openGrill(livePanel(backend, 'alice'));
  await act(() => owner().start());

  const viewer = await openGrill(livePanel(backend, 'viewer'));
  assert.equal(viewer().phase, 'ready');
  assert.equal(viewer().canEdit, false);
  assert.equal(viewer().session, null);

  // Even a direct call is refused by the resolver.
  const sessionId = owner().session.id;
  const refused = await backend.as('viewer')('session.answer', {
    sessionId, questionId: owner().activeQuestion.id, answer: 'x', version: owner().session.version,
  });
  assert.equal(refused.error.code, 'ACCESS_DENIED');
});

test('sessions are private: someone else who can edit never sees the owner\'s session', async () => {
  const backend = setup();
  const owner = await openGrill(livePanel(backend, 'alice'));
  await act(() => owner().start());
  await act(() => owner().answer('Private answer'));

  const other = await openGrill(livePanel(backend, 'bob'));
  assert.equal(other().session, null);
  const peek = await backend.as('bob')('session.get', { sessionId: owner().session.id });
  assert.equal(peek.error.code, 'NOT_FOUND');
});

test('when access is refused later, saved answers and unsent text leave the screen', async () => {
  let canEdit = true;
  const backend = setup({ access: () => ({ canView: true, canEdit }) });
  const grill = await openGrill(livePanel(backend));
  await act(() => grill().start());
  await act(() => grill().answer('Saved answer'));
  grill().setDraft(grill().activeQuestion.id, 'Unsent text');
  await settle();

  canEdit = false;
  await act(() => grill().refresh());
  assert.equal(grill().phase, 'blocked');
  assert.equal(grill().error.code, 'ACCESS_DENIED');
  assert.equal(grill().session, null);
  assert.deepEqual(grill().drafts, {});

  // Try again with view access only: still nothing saved is shown.
  await act(() => grill().open());
  assert.equal(grill().phase, 'ready');
  assert.equal(grill().canEdit, false);
  assert.equal(grill().session, null);

  // With edit access back, the saved work returns.
  canEdit = true;
  await act(() => grill().open());
  assert.equal(grill().session.answered[0].answer, 'Saved answer');
});

test('a failed save is shown, and the typed answer is kept', async () => {
  const backend = setup();
  const panel = livePanel(backend);
  const grill = await openGrill(panel);
  await act(() => grill().start());
  const questionId = grill().activeQuestion.id;
  grill().setDraft(questionId, 'Keep me');
  await settle();

  backend.store.updateSessionWithVersion = async () => {
    throw Object.assign(new Error('PRIVATE SQL DETAIL'), { name: 'SqlError' });
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    await act(() => grill().answer('Keep me'));
  } finally {
    console.error = originalError;
  }
  assert.equal(grill().error.code, 'SAVE_FAILED');
  assert.equal(grill().error.retryable, true);
  assert.equal(grill().notice, '');
  assert.equal(grill().needsReload, false);
  assert.equal(grill().drafts[questionId], 'Keep me');
  assert.equal(grill().session.answered.length, 0);
});

test('results come from the finished session and are hidden when access is refused', async () => {
  let canEdit = true;
  const backend = setup({ access: () => ({ canView: true, canEdit }) });
  const grill = await openGrill(livePanel(backend));
  await act(() => grill().start());
  await act(() => grill().answer('An answer'));
  await act(() => grill().finish());

  const panel = livePanel(backend);
  const results = await renderHook(() => useCriteriaResults(panel.call, { pollMs: 0 }));
  await settle();
  assert.equal(results().phase, 'ready');
  assert.ok(results().results.criteria.length > 0);
  assert.equal(results().results.sessionId, grill().session.id);

  // Edit access is removed while the results are open: the next action is refused, and they leave the screen.
  canEdit = false;
  await act(() => results().retry());
  assert.equal(results().error.code, 'ACCESS_DENIED');
  assert.equal(results().phase, 'blocked');
  assert.equal(results().results, null);

  // Opening again with view access only still shows nothing private.
  await act(() => results().open());
  assert.equal(results().canEdit, false);
  assert.equal(results().results, null);
});
