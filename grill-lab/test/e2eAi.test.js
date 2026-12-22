// #169 / #172 end to end, with the AI on: the screen hooks (useGrillSession, useCriteriaResults) run against
// the real resolvers, wired the same way as the panel (createCall). Jobs go through the real startAiJob, a
// queue that delivers them on its own (like the Forge queue), the real runAiJob, and the real AI handlers.
// Only Forge SQL (in-memory stores) and callModel (a scripted fake that follows the real one's rule: Cloudflare
// is tried only when OpenRouter returns 429 and the Cloudflare settings were passed) are replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { createCall } from '../src/frontend/createCall.js';
import { useCriteriaResults } from '../src/frontend/criteria-results/useCriteriaResults.js';
import { useGrillSession } from '../src/frontend/grill-session/useGrillSession.js';
import { registerSessionResolvers } from '../src/resolvers/session.js';
import { startAiJob } from '../src/ai/aiJobs.js';
import { runAiJob } from '../src/ai/jobRunner.js';
import { createAiHandlers } from '../src/ai/aiHandlers.js';
import { createFakeStore, createFakeDrafts } from './helpers/fakeSessionBackend.js';
import { createJobs } from './helpers/fakeJobs.js';

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const quiet = { info() {}, warn() {} };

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

// Lets the screen and the queued jobs run until `done()` is true (or fails after a while).
const waitFor = async (done, what) => {
  for (let i = 0; i < 200; i += 1) {
    if (done()) return;
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  assert.fail(`timed out waiting for: ${what}`);
};

const CLARITY = ['goal', 'behavior', 'dependencies', 'constraints', 'definition_of_done']
  .map((area) => ({ area, state: 'needs_attention' }));

// A scripted AI provider. `modes` is used one per call; the last one repeats.
//   ok: answers (questions numbered by how many were answered or skipped so far)
//   overloaded: AI_LIMIT_REACHED (OpenRouter's free host is busy, or Cloudflare's daily limit)
//   fail: AI_FAILED     unconfirmed: AI_UNCONFIRMED
const fakeProvider = (name, modes, { offerAfter = Infinity, log = [] } = {}) => {
  const calls = [];
  const answer = async (args) => {
    calls.push(args);
    const mode = modes[Math.min(calls.length - 1, modes.length - 1)];
    if (mode === 'overloaded') return { ok: false, code: 'AI_LIMIT_REACHED' };
    if (mode === 'fail') return { ok: false, code: 'AI_FAILED' };
    if (mode === 'unconfirmed') return { ok: false, code: 'AI_UNCONFIRMED' };
    const { request } = args;
    if (request.requestedType === 'criteria_draft') {
      return {
        ok: true,
        reply: {
          payload: {
            criteria: [{ id: 'ac-1', text: `[${name}] Managers can download the report as CSV.`, sourceIds: ['jira-1'] }],
            // The model repeats each skip in its own words; the app must list it only once.
            openDecisions: [
              ...request.skipped.map((s, i) => ({ id: `m-${i}`, text: `${s.question} (question skipped)` })),
              { id: 'od-x', text: 'Which date format should the file use?' },
            ],
          },
        },
      };
    }
    const asked = request.answered.length + request.skipped.length;
    if (asked >= offerAfter) return { ok: true, reply: { payload: { action: 'offer_draft', clarity: CLARITY } } };
    return {
      ok: true,
      reply: { payload: { action: 'ask', question: `[${name}] Question ${asked + 1}?`, why: 'The ticket does not say.', clarity: CLARITY } },
    };
  };
  const call = async (args) => {
    const res = await answer(args);
    log.push(`${name} ${res.ok ? 'ok' : res.code}`);
    return res;
  };
  return { call, calls };
};

const BOTH = { OPENROUTER_API_KEY: 'or-key', CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'cf-token' };

// The backend with AI on, and a panel `call` for one person on one ticket.
const createApp = ({ openrouter = ['ok'], cloudflare = ['ok'], offerAfter, env = BOTH } = {}) => {
  const defined = {};
  const resolver = { define: (name, fn) => { defined[name] = fn; } };
  const store = createFakeStore();
  const drafts = createFakeDrafts();
  const jobs = createJobs();
  let n = 0;
  const newId = () => `id-${(n += 1)}`;
  const providerLog = [];
  const or = fakeProvider('openrouter', openrouter, { offerAfter, log: providerLog });
  const cf = fakeProvider('cloudflare', cloudflare, { offerAfter, log: providerLog });
  // The same rule as the real callModel (#172): Cloudflare only after a 429 from OpenRouter, and only
  // when the handlers passed both Cloudflare settings.
  const callModel = async (args) => {
    const res = await or.call(args);
    if (res.code !== 'AI_LIMIT_REACHED' || !args.cloudflare) return res;
    return cf.call(args);
  };
  const handlers = createAiHandlers({
    store, drafts, jobs, newId,
    callModel,
    fetchFn: async () => { throw new Error('no network in tests'); },
    env,
    log: quiet,
  });
  const counter = { reserved: 0 };
  counter.reserve = async () => { counter.reserved += 1; return { ok: true, periods: [] }; };
  counter.release = async () => {};
  // Like the Forge queue: the job runs on its own, a moment after it is pushed.
  const queue = { push: async ({ body }) => { setTimeout(() => runAiJob({ jobId: body.jobId }, { jobs, counter, handlers, log: quiet }), 0); } };
  registerSessionResolvers(resolver, {
    checkTicketAccess: async () => ({ canView: true, canEdit: true }),
    canEditIssue: async () => ({ ok: true, data: { canEdit: true } }),
    revalidateSources: async () => ({ ok: true, data: { allSourcesVerified: true } }),
    deps: { store, jobs, drafts, newId, requeue: null, ai: { enabled: () => true, startJob: (args) => startAiJob(args, { jobs, queue, newId }) } },
  });
  const ctx = { accountId: 'alice', cloudId: 'site-1', extension: { issue: { id: '10001', key: 'PI-1' } } };
  const sent = [];
  const invoke = (operation, payload) => {
    sent.push(operation);
    return defined[operation]({ context: ctx, payload });
  };
  const storage = () => ({ load: () => null, save: () => {} });
  const call = createCall(ctx, { useMock: false, invoke, createStorage: storage });
  return { call, sent, jobs, store, drafts, counter, or, cf, providerLog };
};

const openGrill = async (app) => {
  const grill = await renderHook(() => useGrillSession(app.call, { pollMs: 0 }));
  await waitFor(() => grill().phase === 'ready', 'the panel to open');
  return grill;
};
const openResults = async (app) => {
  const results = await renderHook(() => useCriteriaResults(app.call, { pollMs: 0 }));
  await waitFor(() => results().phase === 'ready' && !results().busy, 'the results to load');
  return results;
};
const questionText = (grill) => grill().activeQuestion && grill().activeQuestion.text;

test('e2e: the full Grill flow with AI: start, answer, skip, finish, results', async () => {
  const app = createApp();
  const grill = await openGrill(app);
  assert.equal(grill().aiMode, true);
  assert.equal(grill().session, null);

  await act(() => grill().start());
  assert.equal(grill().error, null);
  assert.equal(questionText(grill), '[openrouter] Question 1?');

  await act(() => grill().answer('Managers and admins.'));
  assert.equal(grill().error, null);
  assert.equal(questionText(grill), '[openrouter] Question 2?');
  assert.equal(grill().notice, 'Answer saved.');

  await act(() => grill().skip());
  assert.equal(questionText(grill), '[openrouter] Question 3?');

  await act(() => grill().answer('Up to 50,000 rows.'));
  assert.equal(questionText(grill), '[openrouter] Question 4?');
  assert.equal(grill().session.answered.length, 2);
  assert.equal(grill().session.skipped.length, 1);

  let opened = false;
  await act(() => grill().finish(() => { opened = true; }));
  assert.equal(opened, true);
  assert.equal(grill().session.status, 'complete');
  assert.equal(grill().session.skipped.length, 2, 'Finish turns the open question into a skipped one');

  const results = await openResults(app);
  assert.equal(results().error, null);
  assert.deepEqual(results().results.criteria.map((c) => c.text), ['[openrouter] Managers can download the report as CSV.']);
  const decisions = results().results.openDecisions.map((d) => d.text);
  assert.deepEqual(decisions, ['[openrouter] Question 2?', '[openrouter] Question 4?', 'Which date format should the file use?'],
    'each skipped question is listed once, plus the AI\'s own open decision');

  // The AI was asked once per turn (4 questions + 1 draft), and only OpenRouter was needed.
  assert.equal(app.or.calls.length, 5);
  assert.equal(app.cf.calls.length, 0);
  assert.equal(app.counter.reserved, 5);
  // Jobs hold only ids and versions, never answers.
  for (const job of app.jobs.jobs.values()) {
    assert.ok(!JSON.stringify(job.input ?? {}).includes('Managers and admins'), 'no answer text in a job');
  }

  // Opening the results again reads the saved draft; the AI is not asked again.
  const again = await openResults(app);
  assert.equal(again().results.criteria.length, 1);
  assert.equal(app.or.calls.length, 5);
});

test('e2e: OpenRouter overloaded the whole time, so Cloudflare runs the whole session', async () => {
  const app = createApp({ openrouter: ['overloaded'] });
  const grill = await openGrill(app);
  await act(() => grill().start());
  assert.equal(questionText(grill), '[cloudflare] Question 1?');
  await act(() => grill().answer('Yes.'));
  assert.equal(questionText(grill), '[cloudflare] Question 2?');
  await act(() => grill().finish());

  const results = await openResults(app);
  assert.equal(results().error, null);
  assert.equal(results().results.criteria[0].text, '[cloudflare] Managers can download the report as CSV.');
  assert.deepEqual(app.providerLog.slice(0, 2), ['openrouter AI_LIMIT_REACHED', 'cloudflare ok']);
  assert.equal(app.counter.reserved, 3, 'each turn counts once, even when two providers were asked');
});

test('e2e: OpenRouter only (no Cloudflare settings) still works', async () => {
  const app = createApp({ env: { OPENROUTER_API_KEY: 'or-key' } });
  const grill = await openGrill(app);
  await act(() => grill().start());
  assert.equal(questionText(grill), '[openrouter] Question 1?');
  assert.equal(app.cf.calls.length, 0);
});

test('e2e: when the AI says it has enough, the screen offers Finish, and results follow', async () => {
  const app = createApp({ offerAfter: 2 });
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().answer('A'));
  await act(() => grill().answer('B'));
  assert.equal(grill().activeQuestion, null);
  assert.equal(grill().readyToDraft, true);
  assert.equal(grill().session.status, 'active', 'only Finish ends the session');

  // Getting the next question again doesn't ask the AI again.
  const before = app.or.calls.length;
  await act(() => grill().start());
  assert.equal(grill().readyToDraft, true);
  assert.equal(app.or.calls.length, before);

  await act(() => grill().finish());
  const results = await openResults(app);
  assert.equal(results().results.criteria.length, 1);
  assert.deepEqual(results().results.openDecisions.map((d) => d.text), ['Which date format should the file use?']);
});

test('e2e: when both providers fail, the error is shown, nothing is lost, and Try again works', async () => {
  const app = createApp({ openrouter: ['ok', 'fail', 'ok'], cloudflare: ['fail', 'ok'] });
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().answer('Saved before the AI failed.'));
  assert.equal(grill().error.code, 'AI_FAILED');
  assert.equal(grill().error.retryable, true);
  assert.equal(grill().activeQuestion, null);
  assert.equal(grill().session.answered.length, 1, 'the answer was saved even though the AI failed');

  // "Get the next question" (start) tries again as a new attempt.
  await act(() => grill().start());
  assert.equal(grill().error, null);
  assert.equal(questionText(grill), '[openrouter] Question 2?');
});

test('e2e: when both providers are over their limits, the screen says so and the work is kept', async () => {
  const app = createApp({ openrouter: ['ok', 'overloaded'], cloudflare: ['overloaded'] });
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().answer('Kept.'));
  assert.equal(grill().error.code, 'AI_LIMIT_REACHED');
  assert.equal(grill().session.answered.length, 1);
});

test('e2e: an unconfirmed AI result is not retried on its own; Pause and Continue starts a fresh turn', async () => {
  const app = createApp({ openrouter: ['ok', 'unconfirmed', 'ok'] });
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().answer('A'));
  assert.equal(grill().error.code, 'AI_UNCONFIRMED');
  assert.equal(app.cf.calls.length, 0, 'an unconfirmed call is never followed by another provider');

  // Start again returns the same unconfirmed turn: no new AI call.
  const calls = app.or.calls.length;
  await act(() => grill().start());
  assert.equal(grill().error.code, 'AI_UNCONFIRMED');
  assert.equal(app.or.calls.length, calls);

  // Pause, then Continue: the session version changes, so a new turn starts.
  await act(() => grill().pause());
  await act(() => grill().start());
  assert.equal(grill().error, null);
  assert.equal(questionText(grill), '[openrouter] Question 2?');
});

test('e2e: Pause and Continue with a question on screen shows the same question without asking the AI', async () => {
  const app = createApp();
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().pause());
  assert.equal(grill().session.status, 'paused');

  const reopened = await openGrill(app); // a new visit to the ticket
  assert.equal(reopened().session.status, 'paused');
  await act(() => reopened().start());
  assert.equal(questionText(reopened), '[openrouter] Question 1?');
  assert.equal(app.or.calls.length, 1);
});

test('e2e: if the draft fails, the results screen shows Try again, and it works', async () => {
  const app = createApp({ openrouter: ['ok', 'fail', 'ok'], cloudflare: ['fail'] });
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().finish());
  const results = await openResults(app);
  assert.equal(results().error.code, 'AI_FAILED');
  assert.equal(results().error.action, 'write');
  await act(() => results().retry());
  await waitFor(() => !results().busy, 'the retry');
  assert.equal(results().error, null);
  assert.equal(results().results.criteria.length, 1);
});

// "Start a new session" (shown only on a finished session): a new session with new AI questions.
// The finished session and its results are kept, and the results screen follows the new session.
test('e2e: after Finish, Start a new session begins a new AI session and keeps the old one', async () => {
  const app = createApp();
  const grill = await openGrill(app);
  await act(() => grill().start());
  await act(() => grill().answer('Managers and admins.'));
  await act(() => grill().finish(() => {}));
  const oldId = grill().session.id;
  assert.equal(grill().session.status, 'complete');
  const oldResults = await openResults(app);
  assert.equal(oldResults().results.criteria.length, 1);

  await act(() => grill().start());
  assert.equal(grill().error, null);
  const fresh = grill().session;
  assert.notEqual(fresh.id, oldId);
  assert.equal(fresh.status, 'active');
  assert.equal(fresh.answered.length + fresh.skipped.length, 0);
  assert.equal(questionText(grill), '[openrouter] Question 1?', 'the AI starts over for the new session');
  assert.equal(grill().readyToDraft, false);

  // The finished session is untouched.
  const kept = await app.store.getSessionById({ sessionId: oldId, siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'alice' });
  assert.equal(kept.status, 'complete');

  // Opening the panel again shows the new session, and its results are not the old ones.
  const reopened = await openGrill(app);
  assert.equal(reopened().session.id, fresh.id);
  const results = await openResults(app);
  assert.equal(results().results, null, 'no results until the new session is finished');
});
