import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { createMockGrillBackend } from '../src/frontend/mock/mockGrillBackend.js';
import { createMockGuidanceBackend } from '../src/frontend/mock/mockGuidanceBackend.js';
import { buildMockGuidance } from '../src/frontend/mock/mockGuidance.js';
import {
  confidenceNote, labelFor, openQuestions, sourceSummary, sourcesFor,
} from '../src/frontend/context-lab/guidanceView.js';
import { useContextLab } from '../src/frontend/context-lab/useContextLab.js';

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Keeps saved data as text, the way a browser does.
const createStorage = () => {
  let saved = null;
  return {
    load: () => JSON.parse(saved),
    save: (state) => {
      saved = JSON.stringify(state);
    },
  };
};

const createBackend = () =>
  createMockGuidanceBackend({
    base: createMockGrillBackend({ storage: createStorage(), delayMs: 0, jobMs: 0 }),
    storage: createStorage(),
    delayMs: 0,
    jobMs: 0,
  });

// Asks for guidance and waits for the pretend AI, returning what guidance.get gives back.
const getGuidance = async (call, question) => {
  const opened = await call('panel.open');
  const payload = { requestId: opened.nextRequestId };
  if (question) payload.question = question;
  const requested = await call('guidance.request', payload);
  if (!requested.ok) return requested;
  const job = await call('job.status', { jobId: requested.data.jobId });
  if (job.data.state !== 'succeeded') return job;
  return call('guidance.get');
};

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
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

const verified = { id: 'a', title: 'A', status: 'verified' };
const missing = { id: 'b', title: 'B', status: 'unavailable' };

test('a fact with a verified source keeps its label', () => {
  const label = labelFor({ kind: 'fact', sourceIds: ['a'] }, [verified]);
  assert.equal(label.text, 'Fact');
  assert.equal(label.isUnsupported, false);
});

test('a fact or conclusion without a verified source is flagged, never shown as verified', () => {
  assert.equal(labelFor({ kind: 'fact', sourceIds: ['b'] }, [missing]).text, 'Fact, unverified');
  assert.equal(labelFor({ kind: 'conclusion', sourceIds: [] }, []).isUnsupported, true);
  // A source id the backend never described counts as unavailable.
  assert.equal(sourcesFor(['ghost'], [])[0].status, 'unavailable');
  assert.equal(labelFor({ kind: 'fact', sourceIds: ['ghost'] }, []).isUnsupported, true);
});

test('proposals, assumptions and unknowns need no source', () => {
  for (const kind of ['proposal', 'assumption', 'unknown']) {
    assert.equal(labelFor({ kind, sourceIds: [] }, []).isUnsupported, false);
  }
});

test('confidence note covers unapproved criteria, partial sources, both, or neither', () => {
  const base = { sources: [verified] };
  assert.equal(confidenceNote({ ...base, criteriaStatus: 'approved' }), null);
  assert.match(confidenceNote({ ...base, criteriaStatus: 'not_approved' }), /Criteria aren't approved/);
  assert.match(confidenceNote({ criteriaStatus: 'approved', sources: [verified, missing] }), /Some sources/);
  assert.match(
    confidenceNote({ criteriaStatus: 'not_approved', sources: [verified, missing] }),
    /aren't approved and some sources/
  );
  assert.deepEqual(sourceSummary([verified, missing]), { verified: 1, total: 2, isPartial: true });
});

test('open questions list assumptions, unknowns and unsupported claims', () => {
  const guidance = {
    sources: [verified],
    response: {
      statements: [
        { id: '1', kind: 'fact', sourceIds: ['a'] },
        { id: '2', kind: 'assumption', sourceIds: [] },
        { id: '3', kind: 'unknown', sourceIds: [] },
        { id: '4', kind: 'conclusion', sourceIds: ['b'] },
      ],
    },
  };
  assert.deepEqual(openQuestions(guidance).map((s) => s.id), ['2', '3', '4']);
});

test('sample guidance follows the guidance contract', () => {
  for (const options of [{ criteriaStatus: 'approved' }, { criteriaStatus: 'not_approved', minimal: true }]) {
    const response = buildMockGuidance(options);
    assert.equal(response.type, 'guidance');
    assert.equal(response.payload.criteriaStatus, options.criteriaStatus);
    assert.ok(response.payload.steps.length >= 1);
    assert.ok(response.payload.verification.length >= 1);
    const listed = response.sources.map((s) => s.id);
    const items = [...response.statements, ...response.payload.steps];
    for (const item of items) {
      for (const id of item.sourceIds) assert.ok(listed.includes(id), `${id} is listed in sources`);
      if (item.kind === 'fact' || item.kind === 'conclusion') assert.ok(item.sourceIds.length > 0);
    }
  }
});

test('mock: no guidance until asked, then not-approved guidance with every source verified', async () => {
  const call = createBackend();
  assert.equal((await call('panel.open')).data.guidance, null);
  assert.equal((await call('guidance.get')).error.code, 'NOT_FOUND');

  const got = await getGuidance(call);
  assert.equal(got.data.criteriaStatus, 'not_approved');
  assert.equal(got.data.freshness, 'current');
  assert.ok(got.data.sources.every((s) => s.status === 'verified' && s.title && s.link));
  assert.equal((await call('panel.open')).data.guidance.exists, true);
});

test('mock: markers switch approval, partial sources, freshness and the minimal response', async () => {
  const call = createBackend();
  let got = await getGuidance(call, '#approved #partial #outdated Show more');
  assert.equal(got.data.criteriaStatus, 'approved');
  assert.equal(got.data.criteriaVersion, 1);
  assert.equal(got.data.freshness, 'outdated');
  assert.equal(got.data.question, 'Show more');
  assert.deepEqual(
    got.data.sources.map((s) => s.status).sort(),
    ['incomplete', 'unavailable', 'verified', 'verified']
  );

  got = await getGuidance(call, '#minimal #unknown #not-approved');
  assert.equal(got.data.criteriaStatus, 'not_approved');
  assert.equal(got.data.freshness, 'unknown');
  assert.equal(got.data.sources.length, 0);
});

test('mock: AI failures keep the earlier guidance, and hidden fails only once', async () => {
  const call = createBackend();
  await getGuidance(call);
  assert.equal((await getGuidance(call, '#ai-failed')).data.state, 'failed');
  assert.equal((await getGuidance(call, '#unconfirmed')).data.state, 'unconfirmed');
  assert.equal((await getGuidance(call, '#limit')).error.code, 'AI_LIMIT_REACHED');
  assert.equal((await call('guidance.get')).data.freshness, 'current');

  await getGuidance(call, '#hidden');
  // The job above already loaded once, so ask again to see the hidden result.
  await call('guidance.request', { question: '#hidden' });
  assert.equal((await call('guidance.get')).error.code, 'ACCESS_DENIED');
  assert.equal((await call('guidance.get')).ok, true);
});

test('mock: repeating a request ID returns the first job instead of starting another', async () => {
  const call = createBackend();
  const opened = await call('panel.open');
  const first = await call('guidance.request', { requestId: opened.nextRequestId });
  const again = await call('guidance.request', { requestId: opened.nextRequestId });
  assert.equal(again.data.jobId, first.data.jobId);
});

test('mock: other operations still reach the Grill session backend', async () => {
  const call = createBackend();
  const opened = await call('panel.open');
  const started = await call('session.start', { requestId: opened.nextRequestId });
  assert.equal(started.ok, true);
  const job = await call('job.status', { jobId: started.data.jobId });
  assert.equal(job.ok, true);
});

test('hook: opens with no guidance, gets guidance, and keeps it when a later request fails', async () => {
  // Made once, outside the hook: a new backend on every render would reopen the screen each time.
  const backend = createBackend();
  const read = await renderHook(() => useContextLab(backend, { pollMs: 1 }));
  await settle();
  assert.equal(read().phase, 'ready');
  assert.equal(read().guidance, null);

  await act(() => read().request());
  assert.equal(read().guidance.criteriaStatus, 'not_approved');
  assert.equal(read().notice, 'New guidance is ready.');

  let arrived;
  await act(async () => {
    arrived = await read().request('#ai-failed');
  });
  assert.equal(arrived, false);
  assert.equal(read().error.code, 'AI_FAILED');
  assert.equal(read().guidance.criteriaStatus, 'not_approved');
});

test('hook: a timeout offers Check again without starting a new job', async () => {
  const calls = [];
  const backend = createBackend();
  const call = (operation, payload) => {
    calls.push(operation);
    return backend(operation, payload);
  };
  const read = await renderHook(() => useContextLab(call, { pollMs: 1 }));
  await settle();
  await act(() => read().request('#unconfirmed'));
  assert.equal(read().error.code, 'AI_UNCONFIRMED');
  assert.ok(read().unconfirmedJob);

  const requestsBefore = calls.filter((op) => op === 'guidance.request').length;
  await act(() => read().checkAgain());
  assert.equal(calls.filter((op) => op === 'guidance.request').length, requestsBefore);
  assert.equal(read().error.code, 'AI_UNCONFIRMED');
});

test('hook: access that cannot be confirmed hides saved guidance', async () => {
  const backend = createBackend();
  await getGuidance(backend);
  await backend('guidance.request', { question: '#hidden' });
  const read = await renderHook(() => useContextLab(backend, { pollMs: 1 }));
  await settle();
  assert.equal(read().phase, 'hidden');
  assert.equal(read().guidance, null);

  await act(() => read().open());
  assert.equal(read().phase, 'ready');
  assert.ok(read().guidance);
});

test('open questions include unsupported and assumption steps even when no statement mentions them', () => {
  const guidance = {
    sources: [verified, missing],
    response: {
      statements: [],
      payload: {
        steps: [
          { text: 'Supported.', kind: 'fact', sourceIds: ['a'] },
          { text: 'Only an unread source.', kind: 'conclusion', sourceIds: ['b'] },
          { text: 'An idea.', kind: 'proposal', sourceIds: [] },
          { text: 'A guess.', kind: 'assumption', sourceIds: [] },
        ],
      },
    },
  };
  const gaps = openQuestions(guidance);
  assert.deepEqual(gaps.map((g) => g.id), ['step-2', 'step-4']);
  assert.equal(gaps[0].text, 'Step 2: Only an unread source.');
  assert.deepEqual(gaps[0].sourceIds, ['b']);
});

test('mock: error markers fail only the first time, so sending the same text again works', async () => {
  const call = createBackend();
  await getGuidance(call);
  for (const marker of ['#ai-failed', '#unconfirmed', '#limit']) {
    const first = await getGuidance(call, `${marker} retry me`);
    assert.equal(first.ok && first.data.state === 'succeeded', false, `${marker} fails first`);
    const again = await getGuidance(call, `${marker} retry me`);
    assert.equal(again.data.freshness, 'current', `${marker} works on retry`);
  }
  // A different question with the same marker fails once too.
  assert.equal((await getGuidance(call, '#limit another')).error.code, 'AI_LIMIT_REACHED');
});

test('hook: a failed status check keeps the job, so Check again can still find the result', async () => {
  const backend = createBackend();
  let dropNextStatus = true;
  const call = (operation, payload) => {
    if (operation === 'job.status' && dropNextStatus) {
      dropNextStatus = false;
      return Promise.reject(new Error('connection dropped'));
    }
    return backend(operation, payload);
  };
  const read = await renderHook(() => useContextLab(call, { pollMs: 1 }));
  await settle();
  await act(() => read().request());
  assert.equal(read().error.code, 'UNKNOWN');
  assert.ok(read().unconfirmedJob);

  const jobId = read().unconfirmedJob;
  await act(() => read().checkAgain());
  assert.equal(read().error, null);
  assert.equal(read().unconfirmedJob, null);
  assert.ok(read().guidance);
  assert.ok(jobId.startsWith('guide-job'));
});

test('mock: #lost-check drops the first check on the job, then answers', async () => {
  const call = createBackend();
  const opened = await call('panel.open');
  const { data } = await call('guidance.request', { requestId: opened.nextRequestId, question: '#lost-check' });
  await assert.rejects(call('job.status', { jobId: data.jobId }));
  assert.equal((await call('job.status', { jobId: data.jobId })).data.state, 'succeeded');
});
