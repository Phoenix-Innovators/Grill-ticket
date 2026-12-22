import { toScreenError } from '../src/frontend/screenError.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { useGrillSession } from '../src/frontend/grill-session/useGrillSession.js';
import { useBackend } from '../src/frontend/useBackend.js';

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

const ok = (data) => ({ ok: true, data, nextRequestId: 'req-next' });
const session = (question, version) => ({
  id: 'gs-1', status: 'active', version, question, answered: [], skipped: [], clarity: [],
});
const q1 = { id: 'q1', text: 'First?' };
const q2 = { id: 'q2', text: 'Second?' };

test('after a save, a failed reload blocks the old question until a reload works', async () => {
  const calls = [];
  let reloadWorks = true;
  const call = async (operation) => {
    calls.push(operation);
    if (operation === 'panel.open') return ok({ canEdit: true, session: null });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok({ state: 'succeeded', result: {} });
    if (operation === 'session.answer') return ok({ version: 2, jobId: 'job-2' });
    if (operation === 'session.get') {
      if (!reloadWorks) return { ok: false, error: { code: 'UNKNOWN', message: 'PRIVATE_PROVIDER_BODY', retryable: true } };
      return ok(calls.includes('session.answer') ? session(q2, 2) : session(q1, 1));
    }
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  await act(() => grill().start());
  assert.equal(grill().activeQuestion.id, 'q1');

  reloadWorks = false;
  await act(() => grill().answer('My answer'));
  assert.equal(grill().needsReload, true);
  assert.equal(grill().reloadState, 'failed');
  assert.equal(grill().error.message, "We couldn't reach Grill Lab.");

  // The out-of-date question can't be answered, skipped, asked about or revisited.
  const before = calls.length;
  await act(() => grill().answer('Again'));
  await act(() => grill().skip());
  await act(() => grill().askFollowUp('Why?'));
  await act(() => grill().revisit('q1'));
  assert.equal(calls.length, before);

  reloadWorks = true;
  await act(() => grill().refresh());
  assert.equal(grill().needsReload, false);
  assert.equal(grill().error, null);
  assert.equal(grill().activeQuestion.id, 'q2');
});

test('while the next question is prepared, says so instead of showing a load failure', async () => {
  let finishJob;
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'session.answer') return ok({ version: 2, jobId: 'job-2' });
    if (operation === 'session.get') return ok(finishJob ? session(q2, 2) : session(q1, 1));
    if (operation === 'job.status') {
      if (finishJob === null) {
        // Holds the job open until the test lets it finish.
        await new Promise((resolve) => {
          finishJob = resolve;
        });
      }
      return ok({ state: 'succeeded', result: {} });
    }
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  await act(() => grill().start());
  assert.equal(grill().reloadState, null);

  finishJob = null;
  let answered;
  await act(async () => {
    answered = grill().answer('My answer');
  });
  await settle();
  // Saved and still working: the question is blocked, with no error and no Load latest.
  assert.equal(grill().reloadState, 'waiting');
  assert.equal(grill().error, null);

  await act(async () => {
    finishJob();
    await answered;
  });
  assert.equal(grill().reloadState, null);
  assert.equal(grill().activeQuestion.id, 'q2');
});

test('after a follow-up, the question is reloaded, or blocked if that fails', async () => {
  const calls = [];
  let reloadWorks = true;
  let reworded = false;
  const call = async (operation) => {
    calls.push(operation);
    if (operation === 'panel.open') return ok({ canEdit: true, session: null });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'session.followUp') {
      reworded = true;
      return ok({ jobId: 'job-2' });
    }
    if (operation === 'job.status') return ok({ state: 'succeeded', result: { payload: { reply: 'I mean this.' } } });
    if (!reloadWorks && ['session.get', 'session.revisit'].includes(operation)) {
      return { ok: false, error: { code: 'UNKNOWN', message: 'PRIVATE_PROVIDER_BODY', retryable: true } };
    }
    const text = reworded ? 'First, reworded?' : 'First?';
    if (operation === 'session.get') {
      return ok({ ...session(q2, 1), skipped: [{ id: 'q1', text }] });
    }
    if (operation === 'session.revisit') {
      return ok({ version: 1, question: { id: 'q1', text }, previousAnswer: null });
    }
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  await act(() => grill().start());

  // Revisiting: the follow-up reloads the revisited question's new wording.
  await act(() => grill().revisit('q1'));
  assert.equal(grill().activeQuestion.text, 'First?');
  await act(() => grill().askFollowUp('What do you mean?'));
  assert.equal(grill().activeQuestion.text, 'First, reworded?');
  assert.equal(grill().replies.q1.reply, 'I mean this.');

  // If that reload fails, the question is blocked until Load latest works.
  reworded = false;
  reloadWorks = false;
  await act(() => grill().askFollowUp('And this?'));
  assert.equal(grill().reloadState, 'failed');
  const before = calls.length;
  await act(() => grill().answer('An answer'));
  assert.equal(calls.length, before);

  reloadWorks = true;
  await act(() => grill().refresh());
  assert.equal(grill().reloadState, null);
  assert.equal(grill().revisiting, null);
});

test('Finish marks the session complete and runs onComplete', async () => {
  let completed = false;
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok({ state: 'succeeded', result: {} });
    if (operation === 'session.get') {
      return ok({
        id: 'gs-1',
        status: completed ? 'complete' : 'active',
        version: completed ? 2 : 1,
        question: completed ? null : q1,
        answered: [],
        skipped: [],
        clarity: [],
      });
    }
    if (operation === 'session.finish') {
      completed = true;
      return ok({ status: 'complete', version: 2 });
    }
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  await act(() => grill().start());
  assert.equal(grill().session.status, 'active');

  let openedResults = false;
  await act(() => grill().finish(() => {
    openedResults = true;
  }));
  assert.equal(grill().session.status, 'complete');
  assert.equal(openedResults, true);
  assert.equal(grill().error, null);
});

test('Finish that hits AI_LIMIT_REACHED keeps the session active and skips onComplete', async () => {
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok({ state: 'succeeded', result: {} });
    if (operation === 'session.get') return ok(session(q1, 1));
    if (operation === 'session.finish') {
      return { ok: false, error: { code: 'AI_LIMIT_REACHED', message: 'Limit hit.', retryable: false } };
    }
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  await act(() => grill().start());

  let openedResults = false;
  await act(() => grill().finish(() => {
    openedResults = true;
  }));
  assert.equal(grill().error.code, 'AI_LIMIT_REACHED');
  assert.equal(grill().session.status, 'active');
  assert.equal(openedResults, false);
});

test('shows an error with a retry when the Jira context cannot be read', async () => {
  let attempts = 0;
  const getContext = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('Bridge unavailable');
    return { accountId: 'a', extension: { issue: { id: '1' } } };
  };
  const backend = () => 'the backend call';
  const result = await renderHook(() => useBackend(getContext, () => backend));
  await settle();
  assert.equal(result().failed, true);
  assert.equal(result().call, null);

  await act(async () => result().retry());
  await settle();
  assert.equal(result().failed, false);
  assert.equal(result().call, backend);
});

test('NOT_CONNECTED has its own safe screen message (#162)', () => {
  const safe = toScreenError({ code: 'NOT_CONNECTED', message: 'PRIVATE_BODY', retryable: false });
  assert.equal(safe.code, 'NOT_CONNECTED');
  assert.doesNotMatch(JSON.stringify(safe), /PRIVATE/);
});

test('screen errors discard provider messages, headers and unrecognized codes', () => {
  for (const code of ['AI_FAILED', 'PRIVATE_CODE', '__proto__']) {
    const safe = toScreenError({ code, message: 'PRIVATE_BODY', headers: 'PRIVATE_KEY', retryable: 'PRIVATE' });
    assert.doesNotMatch(JSON.stringify(safe), /PRIVATE/);
    assert.equal(safe.code, code === 'AI_FAILED' ? code : 'UNKNOWN');
  }
});

// #169: with AI on, panel.open says so, and a turn that answers offer_draft adds no question.
test('with AI on, the hook knows it, and an offer_draft turn shows that the AI is ready to draft', async () => {
  let offer = true;
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null, aiMode: true });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok({ state: 'succeeded', result: offer ? { offerDraft: true, type: 'question' } : { type: 'question' } });
    if (operation === 'session.get') return ok(session(offer ? null : q1, 2));
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  assert.equal(grill().aiMode, true);
  await act(() => grill().start());
  assert.equal(grill().readyToDraft, true);
  assert.equal(grill().activeQuestion, null);

  // A later turn that asks a question clears it.
  offer = false;
  await act(() => grill().start());
  assert.equal(grill().readyToDraft, false);
  assert.equal(grill().activeQuestion.id, 'q1');
});

test('without aiMode from panel.open, the hook stays in sample mode', async () => {
  const call = async (operation) => (operation === 'panel.open' ? ok({ canEdit: true, session: null }) : ok({}));
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0 }));
  await settle();
  assert.equal(grill().aiMode, false);
  assert.equal(grill().readyToDraft, false);
});

// CodeRabbit on #178: when the wait times out while the AI says "ready to draft", Check again must restore it.
test('Check again after a timed-out wait restores the ready-to-draft offer', async () => {
  let jobState = { state: 'running' };
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null, aiMode: true });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok(jobState);
    if (operation === 'session.get') return ok(session(null, 2));
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0, maxWaitMs: 30 }));
  await settle();
  await act(() => grill().start());
  assert.equal(grill().error.code, 'AI_UNCONFIRMED');
  assert.equal(grill().readyToDraft, false);

  jobState = { state: 'succeeded', result: { offerDraft: true } };
  await act(() => grill().refresh());
  assert.equal(grill().readyToDraft, true);
});

test('Check again does not offer a draft when the job has no draft offer', async () => {
  let jobState = { state: 'running' };
  const call = async (operation) => {
    if (operation === 'panel.open') return ok({ canEdit: true, session: null, aiMode: true });
    if (operation === 'session.start') return ok({ sessionId: 'gs-1', jobId: 'job-1' });
    if (operation === 'job.status') return ok(jobState);
    if (operation === 'session.get') return ok(session(null, 2));
    return ok({});
  };
  const grill = await renderHook(() => useGrillSession(call, { pollMs: 0, maxWaitMs: 30 }));
  await settle();
  await act(() => grill().start());
  jobState = { state: 'succeeded', result: {} };
  await act(() => grill().refresh());
  assert.equal(grill().readyToDraft, false);
});
