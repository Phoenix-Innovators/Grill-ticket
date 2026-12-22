// #169: the session resolvers with AI on, end to end through the job pipeline.
// session.start / answer / skip / criteria.draft queue real jobs (startAiJob), the worker runs them
// (runAiJob) with the #169 handlers, and the AI is a fake callModel. Nothing here touches the network.
//
// Rules checked (docs/backend-interfaces.md, Background jobs, rules 5 and 6):
// - Keys are turn:{sessionId}:{version}:{attempt} and draft:{sessionId}:{attempt}.
// - A job holds only the session id and version, never answers.
// - Start reuses a turn; answer and skip start a new one; a failed turn is tried again, up to 3 times.
// - An unconfirmed job is never retried. A late or replaced result is dropped.
// - Only the fixed demo ticket is sent to the AI, never the Jira ticket (docs/sec-02-data-protection.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSessionResolvers } from '../src/resolvers/session.js';
import { startAiJob } from '../src/ai/aiJobs.js';
import { runAiJob } from '../src/ai/jobRunner.js';
import { createAiHandlers, PER_TRY_MS, SAVE_MARGIN_MS } from '../src/ai/aiHandlers.js';
import { JOB_DEADLINE_MS } from '../src/ai/limits.js';
import { DEMO_TICKET } from '../src/ai/demoTicket.mjs';
import { CLARIFICATION_PROMPT, CRITERIA_PROMPT } from '../src/ai/prompts.mjs';
import { createFakeStore, createFakeDrafts } from './helpers/fakeSessionBackend.js';
import { createJobs } from './helpers/fakeJobs.js';
import { createSourceRecord } from '../src/sources/source-record.mjs';

const quiet = { info() {}, warn() {} };
const CLARITY = ['goal', 'behavior', 'dependencies', 'constraints', 'definition_of_done']
  .map((area) => ({ area, state: area === 'goal' ? 'clear' : 'needs_attention' }));

// Replies in the shape callModel returns after checkReply.
const asks = (text) => ({
  ok: true,
  reply: { profile: 'clarification', type: 'question', payload: { action: 'ask', question: text, why: `Why: ${text}`, clarity: CLARITY } },
});
const offersDraft = () => ({
  ok: true,
  reply: { profile: 'clarification', type: 'question', payload: { action: 'offer_draft', clarity: CLARITY } },
});
const drafts = (openDecisions) => ({
  ok: true,
  reply: {
    profile: 'clarification',
    type: 'criteria_draft',
    payload: { criteria: [{ id: 'ac-1', text: 'The CSV opens in Excel.', sourceIds: ['jira-1'] }], openDecisions },
  },
});
const fails = () => ({ ok: false, code: 'AI_FAILED' });
const unconfirmed = () => ({ ok: false, code: 'AI_UNCONFIRMED' });

const setup = ({ env = { OPENROUTER_API_KEY: 'test-key' }, realTickets = false, readTicket } = {}) => {
  const defined = {};
  const resolver = { define: (name, fn) => { defined[name] = fn; } };
  const store = createFakeStore();
  const draftStore = createFakeDrafts();
  const jobs = createJobs();
  let n = 0;
  const newId = () => `id-${(n += 1)}`;
  const pushed = [];
  const queue = { down: false, push: async ({ body }) => { if (queue.down) throw new Error('queue down'); pushed.push(body.jobId); } };
  const ai = { enabled: () => true, realTickets: () => realTickets, startJob: (args) => startAiJob(args, { jobs, queue, newId }) };
  registerSessionResolvers(resolver, {
    checkTicketAccess: async () => ({ canView: true, canEdit: true }),
    canEditIssue: async () => ({ ok: true, data: { canEdit: true } }),
    revalidateSources: async () => ({ ok: true, data: { allSourcesVerified: true } }),
    readTicket,
    deps: { store, jobs, drafts: draftStore, newId, requeue: null, ai },
  });

  // The fake AI: each call takes the next reply (or a function that returns one).
  const model = { replies: [], calls: [] };
  const callModel = async (args) => {
    model.calls.push(args);
    const next = model.replies.shift();
    assert.ok(next, 'the test gave the fake AI a reply for this call');
    return typeof next === 'function' ? next(args) : next;
  };
  // Outgoing AI requests: the fake callModel can make one through args.fetchFn, to check what is logged.
  const fetched = [];
  const fetchFn = async (url) => { fetched.push(url); return { status: 429 }; };
  const logged = [];
  const handlers = createAiHandlers({
    store,
    drafts: draftStore,
    jobs,
    newId,
    callModel,
    log: { info: (...line) => logged.push(line.join(' ')) },
    fetchFn,
    env,
  });
  const counter = { reserved: 0 };
  counter.reserve = async () => { counter.reserved += 1; return { ok: true, periods: [] }; };
  counter.release = async () => {};
  const run = (jobId) => runAiJob({ jobId }, { jobs, counter, handlers, log: quiet });

  const call = (operation, payload = {}) => defined[operation]({
    context: { accountId: 'user-a', cloudId: 'site-1', extension: { issue: { key: 'PI-1', id: '10001' } } },
    payload: { requestId: `req-${operation}`, ...payload },
  });
  const ok = async (operation, payload) => {
    const res = await call(operation, payload);
    assert.equal(res.ok, true, `${operation} failed: ${JSON.stringify(res.error)}`);
    return res.data;
  };
  const get = (sessionId) => ok('session.get', { sessionId });
  return { ok, call, get, run, jobs, store, draftStore, model, counter, pushed, logged, fetched, queue };
};

test('start creates an empty session and queues the first turn with only the session id and version', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  const job = t.jobs.jobs.get(jobId);
  assert.equal(job.idempotencyKey, `turn:${sessionId}:1:1`);
  assert.equal(job.type, 'question');
  assert.equal(job.state, 'queued');
  assert.deepEqual(job.input, { sessionId, sessionVersion: 1 });
  assert.deepEqual(t.pushed, [jobId]);
  const session = await t.get(sessionId);
  assert.equal(session.question, null);
  assert.equal(session.status, 'active');
});

test('running the turn adds the AI question and sends only the demo ticket', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Who may export the report?'));
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'succeeded');

  const session = await t.get(sessionId);
  assert.equal(session.question.text, 'Who may export the report?');
  assert.equal(session.question.why, 'Why: Who may export the report?');
  assert.equal(session.version, 2);
  assert.deepEqual(session.clarity, CLARITY);

  const [sent] = t.model.calls;
  assert.equal(sent.instructions, CLARIFICATION_PROMPT);
  assert.equal(sent.apiKey, 'test-key');
  assert.equal(sent.timeoutMs, PER_TRY_MS);
  assert.equal(sent.request.requestedType, 'question');
  assert.equal(sent.request.ticket.summary, DEMO_TICKET.title);
  assert.equal(sent.request.ticket.description, DEMO_TICKET.description);
  assert.ok(!JSON.stringify(sent.request).includes('PI-1'), 'the Jira ticket key is never sent');

  const status = await t.ok('job.status', { jobId });
  assert.equal(status.state, 'succeeded');
  assert.deepEqual(status.result, { type: 'question' });
});

test('start again reuses the turn: queued, then the one that asked the question on screen', async () => {
  const t = setup();
  const first = await t.ok('session.start');
  const again = await t.ok('session.start');
  assert.equal(again.jobId, first.jobId, 'a queued turn is reused');

  t.model.replies.push(asks('Q1'));
  await t.run(first.jobId);
  const afterAsk = await t.ok('session.start');
  assert.equal(afterAsk.jobId, first.jobId, 'the turn that asked the current question is returned');
  assert.equal(t.jobs.jobs.size, 1, 'no new job was saved');
  assert.equal(t.model.calls.length, 1);
});

test('answer starts a new turn for the new version, and the AI sees the answer', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const before = await t.get(sessionId);

  const answered = await t.ok('session.answer', {
    sessionId, version: before.version, questionId: before.question.id, answer: 'Managers only',
  });
  assert.equal(answered.version, 3);
  const turn = t.jobs.jobs.get(answered.jobId);
  assert.equal(turn.idempotencyKey, `turn:${sessionId}:3:1`);
  assert.deepEqual(turn.input, { sessionId, sessionVersion: 3 }, 'the answer is not copied into the job');

  const waiting = await t.get(sessionId);
  assert.equal(waiting.status, 'active', 'with AI on, no open question means the next one is coming');
  assert.equal(waiting.question, null);

  t.model.replies.push(asks('Q2'));
  await t.run(answered.jobId);
  assert.deepEqual(t.model.calls[1].request.answered, [{ id: before.question.id, question: 'Q1', answer: 'Managers only' }]);
  assert.equal((await t.get(sessionId)).question.text, 'Q2');
});

test('skip starts a new turn, and the AI sees the skipped question', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const before = await t.get(sessionId);

  const skipped = await t.ok('session.skip', { sessionId, version: before.version, questionId: before.question.id });
  assert.equal(t.jobs.jobs.get(skipped.jobId).idempotencyKey, `turn:${sessionId}:3:1`);
  t.model.replies.push(asks('Q2'));
  await t.run(skipped.jobId);
  assert.deepEqual(t.model.calls[1].request.skipped, [{ id: before.question.id, question: 'Q1' }]);
});

test('a failed turn is tried again as the next attempt, up to 3 times', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  let current = jobId;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal(t.jobs.jobs.get(current).idempotencyKey, `turn:${sessionId}:1:${attempt}`);
    t.model.replies.push(fails());
    await t.run(current);
    const status = await t.ok('job.status', { jobId: current });
    assert.equal(status.state, 'failed');
    assert.equal(status.error.code, 'AI_FAILED');
    current = (await t.ok('session.start')).jobId;
  }
  assert.equal(current, t.jobs.byKey(`turn:${sessionId}:1:3`).jobId, 'after 3 failures the last one is returned');
  assert.equal(t.jobs.jobs.size, 3, 'no fourth job was saved');
});

test('an unconfirmed turn is returned as it is and never retried', async () => {
  const t = setup();
  const { jobId } = await t.ok('session.start');
  t.model.replies.push(unconfirmed());
  await t.run(jobId);
  const again = await t.ok('session.start');
  assert.equal(again.jobId, jobId);
  assert.equal(t.jobs.jobs.size, 1);
  const status = await t.ok('job.status', { jobId });
  assert.equal(status.state, 'unconfirmed');
  assert.equal(status.error.code, 'AI_UNCONFIRMED');
  assert.equal(status.error.retryable, false);
});

test('offer_draft adds no question, keeps the session active, and start does not ask again', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(offersDraft());
  await t.run(jobId);

  const session = await t.get(sessionId);
  assert.equal(session.status, 'active', 'only Finish ends the session');
  assert.equal(session.question, null);
  const status = await t.ok('job.status', { jobId });
  assert.deepEqual(status.result, { offerDraft: true, type: 'question' });

  const again = await t.ok('session.start');
  assert.equal(again.jobId, jobId);
  assert.equal(t.model.calls.length, 1, 'the AI was not asked again');
});

test('a result that arrives after Finish is dropped', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  // The user clicks Finish while the AI is still answering.
  t.model.replies.push(async () => {
    await t.ok('session.finish', { sessionId, version: 1 });
    return asks('Too late');
  });
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'dropped_late');
  const session = await t.get(sessionId);
  assert.equal(session.status, 'complete');
  assert.equal(session.question, null);
  assert.equal(session.answered.length + session.skipped.length, 0, 'the late question was not saved');
});

test('a turn queued before Finish is dropped without calling the AI', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  await t.ok('session.finish', { sessionId, version: 1 });
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'dropped');
  assert.equal(t.model.calls.length, 0);
  assert.equal(t.counter.reserved, 0, 'no call was counted');
});

test('an older turn is dropped when a newer one exists', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  await t.jobs.createQueuedJob({
    jobId: 'newer', siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'user-a', type: 'question',
    idempotencyKey: `turn:${sessionId}:1:2`, input: { sessionId, sessionVersion: 1 },
  });
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'dropped');
  assert.equal(t.model.calls.length, 0);
});

test('a save that loses the version check is dropped, not retried', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  // Someone else saves the session between the worker's last read and its save.
  const realUpdate = t.store.updateSessionWithVersion;
  t.store.updateSessionWithVersion = async () => {
    t.store.updateSessionWithVersion = realUpdate;
    throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
  };
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'succeeded');
  assert.deepEqual(t.jobs.jobs.get(jobId).result, { dropped: true, type: 'question' });
  assert.equal((await t.get(sessionId)).question, null);
});

test('a current question id that points at no saved question counts as no question', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(fails());
  await t.run(jobId);
  // A save cut off half way (Forge SQL has no transactions) left a dangling id.
  t.store.sessions.get(sessionId).currentQuestionId = 'ghost';

  const again = await t.ok('session.start');
  assert.equal(t.jobs.jobs.get(again.jobId).idempotencyKey, `turn:${sessionId}:1:2`, 'a new turn starts');
  t.model.replies.push(asks('Q1'));
  await t.run(again.jobId);
  assert.equal((await t.get(sessionId)).question.text, 'Q1');
});

test('a missing API key fails with AI_FAILED before a call is counted', async () => {
  const t = setup({ env: {} });
  const { jobId } = await t.ok('session.start');
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'not_ready');
  assert.equal(t.counter.reserved, 0);
  assert.equal(t.model.calls.length, 0);
  const status = await t.ok('job.status', { jobId });
  assert.equal(status.error.code, 'AI_FAILED');
});

// Start, get one question, skip it, and finish. Returns the session id and the skipped question.
const finishWithOneSkip = async (t) => {
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Should large reports download in the background?'));
  await t.run(jobId);
  const asked = await t.get(sessionId);
  const skipped = await t.ok('session.skip', { sessionId, version: asked.version, questionId: asked.question.id });
  await t.ok('session.finish', { sessionId, version: skipped.version });
  return { sessionId, skippedQuestion: asked.question };
};

test('criteria.draft needs a finished session', async () => {
  const t = setup();
  const { sessionId } = await t.ok('session.start');
  const res = await t.call('criteria.draft', { sessionId });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INVALID_INPUT');
});

test('criteria.draft queues one draft job, and the draft lists each skipped question once', async () => {
  const t = setup();
  const { sessionId, skippedQuestion } = await finishWithOneSkip(t);

  const { jobId } = await t.ok('criteria.draft', { sessionId });
  const job = t.jobs.jobs.get(jobId);
  assert.equal(job.idempotencyKey, `draft:${sessionId}:1`);
  assert.deepEqual(job.input, { sessionId, sessionVersion: 4 });
  assert.equal((await t.ok('criteria.draft', { sessionId })).jobId, jobId, 'the draft job is reused');

  // The model repeats the skip twice (reworded and word for word) and adds one real open decision.
  t.model.replies.push(drafts([
    { id: 'od-1', text: `${skippedQuestion.text} (question skipped)` },
    { id: 'od-2', text: skippedQuestion.text },
    { id: 'od-3', text: 'Which columns go in the file?' },
  ]));
  await t.run(jobId);
  assert.equal(t.model.calls.at(-1).instructions, CRITERIA_PROMPT);
  assert.equal(t.model.calls.at(-1).request.requestedType, 'criteria_draft');

  const draft = await t.ok('criteria.getDraft', { sessionId });
  assert.deepEqual(draft.criteria, [{ id: 'ac-1', text: 'The CSV opens in Excel.', sourceIds: ['jira-1'] }]);
  assert.deepEqual(draft.openDecisions, [
    { id: `skip-${skippedQuestion.id}`, text: skippedQuestion.text, skipped: true },
    { id: 'od-3', text: 'Which columns go in the file?' },
  ]);
  assert.equal((await t.ok('criteria.draft', { sessionId })).jobId, jobId, 'a finished draft job is reused too');
});

test('a failed draft is tried again as the next attempt', async () => {
  const t = setup();
  const { sessionId } = await finishWithOneSkip(t);
  const first = await t.ok('criteria.draft', { sessionId });
  t.model.replies.push(fails());
  await t.run(first.jobId);
  const second = await t.ok('criteria.draft', { sessionId });
  assert.notEqual(second.jobId, first.jobId);
  assert.equal(t.jobs.jobs.get(second.jobId).idempotencyKey, `draft:${sessionId}:2`);
});

// #172: callModel (Alex's #176) falls back to Cloudflare when OpenRouter returns 429. The handlers' part is
// to pass the Cloudflare settings when both are present, and to log which host answered.
const BOTH = { OPENROUTER_API_KEY: 'test-key', CLOUDFLARE_ACCOUNT_ID: ' acct-1 ', CLOUDFLARE_API_TOKEN: 'cf-token' };

test('with both Cloudflare settings, callModel gets them for its fallback', async () => {
  const t = setup({ env: BOTH });
  const { jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  assert.deepEqual(t.model.calls[0].cloudflare, { accountId: 'acct-1', apiToken: 'cf-token' });
  assert.equal(t.model.calls[0].apiKey, 'test-key');
});

test('without both Cloudflare settings, callModel gets no fallback, and OpenRouter alone is used', async () => {
  for (const env of [{ OPENROUTER_API_KEY: 'test-key' }, { OPENROUTER_API_KEY: 'test-key', CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
    { OPENROUTER_API_KEY: 'test-key', CLOUDFLARE_API_TOKEN: 'cf-token' }]) {
    const t = setup({ env });
    const { jobId } = await t.ok('session.start');
    t.model.replies.push(asks('Q1'));
    assert.equal((await t.run(jobId)).outcome, 'succeeded');
    assert.equal(t.model.calls[0].cloudflare, undefined);
  }
});

test('Cloudflare settings without an OpenRouter key are not enough (callModel always starts with OpenRouter)', async () => {
  const t = setup({ env: { CLOUDFLARE_ACCOUNT_ID: 'acct-1', CLOUDFLARE_API_TOKEN: 'cf-token' } });
  const { jobId } = await t.ok('session.start');
  assert.equal((await t.run(jobId)).outcome, 'not_ready');
  assert.equal(t.counter.reserved, 0);
});

test('each AI request logs only its host and status, never the path, request or reply', async () => {
  const t = setup({ env: BOTH });
  const { jobId } = await t.ok('session.start');
  t.model.replies.push(async (args) => {
    await args.fetchFn('https://openrouter.ai/api/v1/chat/completions', { body: 'secret request' });
    await args.fetchFn('https://api.cloudflare.com/client/v4/accounts/acct-1/ai/v1/chat/completions', { body: 'secret request' });
    return asks('Q1');
  });
  await t.run(jobId);
  assert.equal(t.fetched.length, 2);
  assert.deepEqual(t.logged, ['[ai provider] openrouter.ai 429', '[ai provider] api.cloudflare.com 429']);
});

test('the criteria draft passes the Cloudflare settings too', async () => {
  const t = setup({ env: BOTH });
  const { sessionId } = await finishWithOneSkip(t);
  const { jobId } = await t.ok('criteria.draft', { sessionId });
  t.model.replies.push(drafts([{ id: 'od-9', text: 'Which date format?' }]));
  await t.run(jobId);
  const last = t.model.calls.at(-1);
  assert.equal(last.instructions, CRITERIA_PROMPT);
  assert.deepEqual(last.cloudflare, { accountId: 'acct-1', apiToken: 'cf-token' });
});

// CodeRabbit on #178: once an answer or job is saved, a failed push to the queue must not look like a failed save.
test('if queueing fails after an answer is saved, the answer still succeeds with its job id', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const before = await t.get(sessionId);

  t.queue.down = true;
  const saved = await t.ok('session.answer', { sessionId, version: before.version, questionId: before.question.id, answer: 'Managers only' });
  assert.equal(saved.version, before.version + 1);
  assert.ok(saved.jobId);
  assert.equal(t.jobs.jobs.get(saved.jobId).state, 'queued');
  assert.ok(!t.pushed.includes(saved.jobId), 'the push failed, so nothing was queued');
  assert.equal((await t.get(sessionId)).answered.length, 1, 'the answer is saved');

  // The job is still queued, so it can be run (or queued again by job.status) and the next question arrives.
  t.queue.down = false;
  t.model.replies.push(asks('Q2'));
  assert.equal((await t.run(saved.jobId)).outcome, 'succeeded');
  assert.equal((await t.get(sessionId)).question.text, 'Q2');
});

test('if queueing fails on start, the session and its job id are still returned', async () => {
  const t = setup();
  t.queue.down = true;
  const { sessionId, jobId } = await t.ok('session.start');
  assert.equal(t.jobs.jobs.get(jobId).state, 'queued');
  t.queue.down = false;
  t.model.replies.push(asks('Q1'));
  assert.equal((await t.run(jobId)).outcome, 'succeeded');
  assert.equal((await t.get(sessionId)).question.text, 'Q1');
});

test('if queueing fails for the criteria draft, its job id is still returned', async () => {
  const t = setup();
  const { sessionId } = await finishWithOneSkip(t);
  t.queue.down = true;
  const { jobId } = await t.ok('criteria.draft', { sessionId });
  assert.equal(t.jobs.jobs.get(jobId).state, 'queued');
});

test('if the job itself cannot be saved, the change still reports a failed save', async () => {
  const t = setup();
  t.jobs.createQueuedJob = async () => { throw new Error('database busy'); };
  const res = await t.call('session.start');
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SAVE_FAILED');
});

// CodeRabbit on #178: the worker rewrote every older question from its own snapshot, which could undo an answer.
test('the worker writes only the new question, so older answers are never rewritten', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const asked = await t.get(sessionId);
  const answered = await t.ok('session.answer', { sessionId, version: asked.version, questionId: asked.question.id, answer: 'Managers only' });

  const writes = [];
  const real = t.store.updateSessionWithVersion;
  t.store.updateSessionWithVersion = async (args) => { writes.push(args); return real(args); };
  t.model.replies.push(asks('Q2'));
  await t.run(answered.jobId);

  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].questions.map((q) => q.text), ['Q2']);
  const session = await t.get(sessionId);
  assert.equal(session.question.text, 'Q2');
  assert.equal(session.answered[0].answer, 'Managers only');
});

// CodeRabbit on #178: PER_TRY_MS alone did not keep the job inside its deadline. The runner passes the deadline in.
test('the job deadline reaches callModel, with time kept back to save', async () => {
  const t = setup();
  const { jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  const before = Date.now();
  await t.run(jobId);
  const after = Date.now();
  const { deadlineAt } = t.model.calls[0];
  assert.ok(Number.isFinite(deadlineAt));
  assert.ok(deadlineAt >= before + JOB_DEADLINE_MS - SAVE_MARGIN_MS && deadlineAt <= after + JOB_DEADLINE_MS - SAVE_MARGIN_MS);
});

// CodeRabbit on #178: a Pause between the runner's check and the send must stop the send.
test('a Pause that lands after the runner\'s check stops the send, and the call is given back', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  let released = 0;
  t.counter.release = async () => { released += 1; };
  // The runner reserves the call after its own check and before the handler sends: Pause lands there.
  const reserve = t.counter.reserve;
  t.counter.reserve = async (...args) => {
    const s = await t.get(sessionId);
    await t.ok('session.pause', { sessionId, version: s.version });
    return reserve(...args);
  };
  const outcome = await t.run(jobId);
  assert.equal(outcome.outcome, 'dropped');
  assert.equal(t.model.calls.length, 0, 'nothing was sent to the AI');
  assert.equal(released, 1);
  assert.equal((await t.get(sessionId)).status, 'paused');
});

test('a turn whose deadline passed before sending fails, gives its call back, and Start tries again', async () => {
  const t = setup();
  const { sessionId, jobId } = await t.ok('session.start');
  let released = 0;
  t.counter.release = async () => { released += 1; };
  t.model.replies.push(() => ({ ok: false, code: 'AI_FAILED', notSent: true }));
  await t.run(jobId);
  assert.equal(t.jobs.jobs.get(jobId).state, 'failed');
  assert.equal(released, 1);

  const again = await t.ok('session.start');
  assert.notEqual(again.jobId, jobId);
  assert.equal(t.jobs.jobs.get(again.jobId).idempotencyKey, `turn:${sessionId}:1:2`);
});

// #177: with AI_REAL_TICKETS on, the AI gets the open ticket (read as the user, filtered), not the demo ticket.
const REAL_ENV = { OPENROUTER_API_KEY: 'test-key', AI_ENABLED: 'true', AI_REAL_TICKETS: 'true' };
const issueRecord = ({ id = '10001', title = 'Fix the login timeout', content = 'Users are signed out after 5 minutes.' } = {}) => ({
  ...createSourceRecord({ id: `jira-${id}`, type: 'jira_issue', status: 'verified', title, content }),
  issueStatus: 'In Progress',
});
const reader = (result = { ok: true, data: issueRecord() }) => {
  const calls = [];
  const read = async (context) => { calls.push(context); return typeof result === 'function' ? result() : result; };
  return Object.assign(read, { calls });
};
const realSetup = (readTicket = reader()) => setup({ env: REAL_ENV, realTickets: true, readTicket });

test('real tickets: Start reads the open ticket as the user and the AI gets its title and description only', async () => {
  const readTicket = reader();
  const t = realSetup(readTicket);
  assert.equal((await t.ok('panel.open')).aiRealTickets, true);
  const { jobId } = await t.ok('session.start');
  assert.equal(readTicket.calls.length, 1);
  assert.equal(readTicket.calls[0].extension.issue.key, 'PI-1', 'the reader gets the Forge context');
  const { input } = t.jobs.jobs.get(jobId);
  assert.deepEqual(input.ticket, { title: 'Fix the login timeout', description: 'Users are signed out after 5 minutes.' });

  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const sent = t.model.calls[0].request;
  assert.equal(sent.ticket.summary, 'Fix the login timeout');
  assert.ok(sent.sources[0].text.includes('Users are signed out after 5 minutes.'));
  assert.ok(!JSON.stringify(sent).includes(DEMO_TICKET.title), 'the demo ticket is not sent');
  assert.ok(!JSON.stringify(sent).includes('PI-1'), 'the ticket key is never sent');
  assert.ok(!JSON.stringify(sent).includes('In Progress'), 'only the title and description are sent');
});

test('real tickets: an answer reads the ticket again, so the next turn sees edits to it', async () => {
  let title = 'Fix the login timeout';
  const t = realSetup(reader(() => ({ ok: true, data: issueRecord({ title }) })));
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const asked = await t.get(sessionId);
  title = 'Fix the login timeout on mobile';
  const answered = await t.ok('session.answer', { sessionId, version: asked.version, questionId: asked.question.id, answer: 'All users.' });
  assert.equal(t.jobs.jobs.get(answered.jobId).input.ticket.title, 'Fix the login timeout on mobile');
  t.model.replies.push(asks('Q2'));
  await t.run(answered.jobId);
  assert.equal(t.model.calls[1].request.ticket.summary, 'Fix the login timeout on mobile');
});

test('real tickets: the criteria draft job carries the ticket too', async () => {
  const t = realSetup();
  const { sessionId } = await finishWithOneSkip(t);
  const { jobId } = await t.ok('criteria.draft', { sessionId });
  assert.equal(t.jobs.jobs.get(jobId).input.ticket.title, 'Fix the login timeout');
  t.model.replies.push(drafts([]));
  await t.run(jobId);
  assert.equal(t.model.calls.at(-1).request.ticket.summary, 'Fix the login timeout');
});

test('real tickets: if Jira is not connected for the user, Start fails before anything is saved', async () => {
  const t = realSetup(reader({ ok: false, error: { code: 'NOT_CONNECTED' } }));
  const res = await t.call('session.start');
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'NOT_CONNECTED');
  assert.equal((await t.ok('panel.open')).session, null, 'no session was created');
  assert.equal(t.jobs.jobs.size, 0);
});

test('real tickets: if the ticket cannot be read, the answer is not saved and no turn starts', async () => {
  let readable = true;
  const t = realSetup(reader(() => (readable ? { ok: true, data: issueRecord() } : { ok: false, error: { code: 'SOURCE_UNAVAILABLE' } })));
  const { sessionId, jobId } = await t.ok('session.start');
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  const asked = await t.get(sessionId);
  const jobsBefore = t.jobs.jobs.size;

  readable = false;
  const res = await t.call('session.answer', { sessionId, version: asked.version, questionId: asked.question.id, answer: 'All users.' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SOURCE_UNAVAILABLE');
  assert.equal(res.error.retryable, true);
  const after = await t.get(sessionId);
  assert.equal(after.version, asked.version, 'nothing was saved');
  assert.equal(after.answered.length, 0);
  assert.equal(t.jobs.jobs.size, jobsBefore);
});

test('real tickets: a read refused by Jira is an access error', async () => {
  const t = realSetup(reader({ ok: false, error: { code: 'ACCESS_DENIED' } }));
  const res = await t.call('session.start');
  assert.equal(res.error.code, 'ACCESS_DENIED');
});

test('real tickets: a record for a different issue than the one open is refused', async () => {
  const t = realSetup(reader({ ok: true, data: issueRecord({ id: '99999' }) }));
  const res = await t.call('session.start');
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SOURCE_UNAVAILABLE');
  assert.equal(t.jobs.jobs.size, 0);
});

test('real tickets: a long description is cut to 12,000 characters', async () => {
  const t = realSetup(reader({ ok: true, data: issueRecord({ content: 'x'.repeat(20000) }) }));
  const { jobId } = await t.ok('session.start');
  assert.equal(t.jobs.jobs.get(jobId).input.ticket.description.length, 12000);
});

test('real tickets: a job without a ticket sends nothing and never falls back to the demo ticket', async () => {
  const t = realSetup();
  const { jobId } = await t.ok('session.start');
  delete t.jobs.jobs.get(jobId).input.ticket;
  let released = 0;
  t.counter.release = async () => { released += 1; };
  await t.run(jobId);
  assert.equal(t.model.calls.length, 0);
  assert.equal(t.jobs.jobs.get(jobId).state, 'failed');
  assert.equal(released, 1, 'the call was given back');
});

test('real tickets off: the ticket is never read and the demo ticket is sent', async () => {
  const readTicket = reader();
  const t = setup({ realTickets: false, readTicket });
  assert.equal((await t.ok('panel.open')).aiRealTickets, false);
  const { jobId } = await t.ok('session.start');
  assert.equal(readTicket.calls.length, 0);
  assert.equal(t.jobs.jobs.get(jobId).input.ticket, undefined);
  t.model.replies.push(asks('Q1'));
  await t.run(jobId);
  assert.equal(t.model.calls[0].request.ticket.summary, DEMO_TICKET.title);
});
