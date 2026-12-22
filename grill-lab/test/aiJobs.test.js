// BE-07 (#77): AI jobs run once, respect the shared call limits, and never lose good work.
// Uses in-memory stores with the same rules as the Forge SQL ones (one conditional update each).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCallCounter } from '../src/ai/callCounter.js';
import { CALLS_PER_DAY, CALLS_PER_MINUTE, periodKeys } from '../src/ai/limits.js';
import { jobError, runAiJob } from '../src/ai/jobRunner.js';
import { startAiJob } from '../src/ai/aiJobs.js';
import { registerSessionResolvers } from '../src/resolvers/session.js';

const quiet = { info() {}, warn() {} };
const MINUTE = 60 * 1000;
const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);

// Counter store: tryIncrement checks and adds in one step, like the conditional UPDATE.
const createCounterStore = () => {
  const rows = new Map();
  return {
    rows,
    async ensurePeriod(key, limit) {
      if (!rows.has(key)) rows.set(key, { limit, used: 0 });
    },
    async tryIncrement(key) {
      const row = rows.get(key);
      if (row.used + 1 > row.limit) return false;
      row.used += 1;
      return true;
    },
    async decrement(key) {
      const row = rows.get(key);
      if (row.used > 0) row.used -= 1;
    },
  };
};

// Job store: claim only from queued, finish only from running, unique idempotency key.
const createJobStore = () => {
  const jobs = new Map();
  return {
    jobs,
    async createQueuedJob({ jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey, input }) {
      const existing = [...jobs.values()].find((j) => j.siteId === siteId && j.idempotencyKey === idempotencyKey);
      if (existing) return { jobId: existing.jobId, created: false, state: existing.state };
      jobs.set(jobId, { jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey, input, state: 'queued', deleted: false });
      return { jobId, created: true, state: 'queued' };
    },
    async claimJob(jobId) {
      const j = jobs.get(jobId);
      if (!j || j.state !== 'queued' || j.deleted) return false;
      j.state = 'running';
      return true;
    },
    async finishJob({ jobId, state, result, errorCode }) {
      const j = jobs.get(jobId);
      if (!j || j.state !== 'running') return false;
      Object.assign(j, { state, result, errorCode });
      return true;
    },
    async readJobForWorker(jobId) {
      const j = jobs.get(jobId);
      return j ? { ...j } : null;
    },
  };
};

const setup = ({ now = () => T0 } = {}) => {
  const jobs = createJobStore();
  const counterStore = createCounterStore();
  const counter = createCallCounter({ store: counterStore });
  const saved = [];
  let calls = 0;
  let reply = async () => ({ ok: true, result: { text: 'Next question' } });
  let wanted = async () => true;
  const handler = {
    isStillWanted: (job) => wanted(job),
    call: (job) => {
      calls += 1;
      return reply(job);
    },
    save: async (job, result) => {
      saved.push(result);
    },
  };
  const run = (jobId, extra = {}) =>
    runAiJob({ jobId }, { jobs, counter, handlers: { next_question: handler }, now, log: quiet, ...extra });
  const queue = (idempotencyKey = 'turn:s1:2:1') =>
    startAiJob(
      { siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'alice', type: 'next_question', idempotencyKey, input: {} },
      { jobs, queue: { push: async () => {} }, newId: () => `job-${jobs.jobs.size + 1}` },
    );
  return {
    jobs,
    counterStore,
    counter,
    saved,
    run,
    queue,
    calls: () => calls,
    setReply: (fn) => { reply = fn; },
    setWanted: (fn) => { wanted = fn; },
  };
};

// ---- Shared call limits ----

test('the limits are 20 calls a minute and 50 a day, counted by UTC minute and day', () => {
  assert.equal(CALLS_PER_MINUTE, 20);
  assert.equal(CALLS_PER_DAY, 50);
  assert.deepEqual(periodKeys(T0).map((p) => p.key), ['day:2026-12-19', 'minute:2026-12-19T10:00']);
});

test('calls at the same moment never go over the minute limit', async () => {
  const { counter } = setup();
  const results = await Promise.all(Array.from({ length: 30 }, () => counter.reserve(T0)));
  assert.equal(results.filter((r) => r.ok).length, 20);
  assert.ok(results.filter((r) => !r.ok).every((r) => r.code === 'AI_LIMIT_REACHED'));
});

test('the day limit stops calls at 50, and a full minute does not use up the day', async () => {
  const { counter, counterStore } = setup();
  let ok = 0;
  for (let minute = 0; minute < 4; minute += 1) {
    for (let i = 0; i < 25; i += 1) {
      if ((await counter.reserve(T0 + minute * MINUTE)).ok) ok += 1;
    }
  }
  assert.equal(ok, 50);
  assert.equal(counterStore.rows.get('day:2026-12-19').used, 50);
  // The next day starts again.
  assert.equal((await counter.reserve(T0 + 24 * 60 * MINUTE)).ok, true);
});

// ---- Running jobs ----

test('a job calls the AI once, saves the result and succeeds', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  const out = await t.run(jobId);
  assert.equal(out.outcome, 'succeeded');
  assert.equal(t.calls(), 1);
  assert.equal(t.saved.length, 1);
  assert.equal(t.jobs.jobs.get(jobId).state, 'succeeded');
});

test('starting the same work twice saves one job; a still-queued job is queued again, a finished one is not', async () => {
  const t = setup();
  const pushes = [];
  const start = () =>
    startAiJob(
      { siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'alice', type: 'next_question', idempotencyKey: 'turn:s1:2:1', input: {} },
      { jobs: t.jobs, queue: { push: async (m) => pushes.push(m) }, newId: () => `job-${t.jobs.jobs.size + 1}` },
    );
  const first = await start();
  const second = await start();
  assert.equal(second.jobId, first.jobId);
  assert.equal(second.created, false);
  assert.equal(t.jobs.jobs.size, 1);
  // Still queued, so it is queued again (its first queueing may have been lost).
  assert.equal(pushes.length, 2);

  await t.run(first.jobId);
  await start();
  assert.equal(pushes.length, 2); // finished: nothing more is queued
  assert.equal(t.calls(), 1);
});

test('a repeated or concurrent delivery of one job calls the AI only once', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  const outcomes = await Promise.all([t.run(jobId), t.run(jobId), t.run(jobId)]);
  assert.equal(t.calls(), 1);
  assert.equal(outcomes.filter((o) => o.outcome === 'succeeded').length, 1);
  assert.equal(outcomes.filter((o) => o.outcome === 'duplicate').length, 2);
  // Delivered again later: still nothing.
  assert.equal((await t.run(jobId)).outcome, 'duplicate');
  assert.equal(t.calls(), 1);
});

test('over the limit, the AI is not called and the job fails with AI_LIMIT_REACHED', async () => {
  const t = setup();
  for (let i = 0; i < 20; i += 1) await t.counter.reserve(T0);
  const { jobId } = await t.queue();
  const out = await t.run(jobId);
  assert.equal(out.code, 'AI_LIMIT_REACHED');
  assert.equal(t.calls(), 0);
  assert.equal(t.jobs.jobs.get(jobId).state, 'failed');
});

test('a timeout is unconfirmed, still counts against the limit, and is not retried', async () => {
  const t = setup();
  t.setReply(() => new Promise(() => {})); // never answers
  const { jobId } = await t.queue();
  const out = await t.run(jobId, { deadlineMs: 20 });
  assert.equal(out.outcome, 'unconfirmed');
  assert.equal(t.jobs.jobs.get(jobId).state, 'unconfirmed');
  assert.equal(t.jobs.jobs.get(jobId).errorCode, 'AI_UNCONFIRMED');
  assert.equal(t.counterStore.rows.get('minute:2026-12-19T10:00').used, 1);
  assert.equal(t.saved.length, 0);
  assert.equal((await t.run(jobId)).outcome, 'duplicate');
  assert.equal(t.calls(), 1);
});

test('a timeout reported by the AI call is unconfirmed too, and an error after sending is never "failed"', async () => {
  const t = setup();
  t.setReply(async () => ({ ok: false, code: 'AI_UNCONFIRMED' }));
  const a = await t.queue('a');
  assert.equal((await t.run(a.jobId)).outcome, 'unconfirmed');

  t.setReply(async () => { throw new Error('socket hang up'); });
  const b = await t.queue('b');
  assert.equal((await t.run(b.jobId)).outcome, 'unconfirmed');
});

test('a known failure saves nothing, so the last good result stays', async () => {
  const t = setup();
  const good = await t.queue('good');
  await t.run(good.jobId);
  assert.equal(t.saved.length, 1);

  t.setReply(async () => ({ ok: false, code: 'AI_FAILED' }));
  const bad = await t.queue('bad');
  const out = await t.run(bad.jobId);
  assert.equal(out.code, 'AI_FAILED');
  assert.equal(t.saved.length, 1);
  assert.deepEqual(t.saved[0], { text: 'Next question' });
});

test('a 429 from the AI provider fails with AI_LIMIT_REACHED', async () => {
  const t = setup();
  t.setReply(async () => ({ ok: false, code: 'AI_LIMIT_REACHED' }));
  const { jobId } = await t.queue();
  assert.equal((await t.run(jobId)).code, 'AI_LIMIT_REACHED');
});

test('deleted or replaced work is dropped without calling the AI', async () => {
  const t = setup();
  const deleted = await t.queue('deleted');
  t.jobs.jobs.get(deleted.jobId).deleted = true;
  assert.equal((await t.run(deleted.jobId)).outcome, 'duplicate'); // a deleted job can't be claimed

  t.setWanted(async () => false); // for example, the session is complete
  const replaced = await t.queue('replaced');
  assert.equal((await t.run(replaced.jobId)).outcome, 'dropped');
  assert.equal(t.calls(), 0);
  assert.equal(t.saved.length, 0);
});

test('a late result for work deleted while the AI was answering is not saved', async () => {
  const t = setup();
  let wanted = true;
  t.setWanted(async () => wanted);
  t.setReply(async () => {
    wanted = false; // the user finished the session, or a newer turn started
    return { ok: true, result: { text: 'Too late' } };
  });
  const { jobId } = await t.queue();
  assert.equal((await t.run(jobId)).outcome, 'dropped_late');
  assert.equal(t.saved.length, 0);
  assert.equal(t.jobs.jobs.get(jobId).result.dropped, true);
});

test('a finished job never changes', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  await t.run(jobId);
  assert.equal(await t.jobs.finishJob({ jobId, state: 'failed', errorCode: 'AI_FAILED' }), false);
  assert.equal(t.jobs.jobs.get(jobId).state, 'succeeded');
});

test('a job type with no handler fails safely without calling anything', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  const out = await runAiJob({ jobId }, { jobs: t.jobs, counter: t.counter, handlers: {}, now: () => T0, log: quiet });
  assert.equal(out.code, 'AI_FAILED');
  assert.equal(t.counterStore.rows.size, 0);
});

test('if queueing fails, the saved job is still returned (not queued), and starting again queues it', async () => {
  const t = setup();
  let down = true;
  const pushes = [];
  const start = () =>
    startAiJob(
      { siteId: 'site-1', ticketKey: 'PI-1', ownerAccountId: 'alice', type: 'next_question', idempotencyKey: 'k', input: {} },
      {
        jobs: t.jobs,
        queue: { push: async (m) => { if (down) throw new Error('queue down'); pushes.push(m); } },
        newId: () => 'job-x',
      },
    );
  const first = await start();
  assert.deepEqual(first, { jobId: 'job-x', created: true, queued: false });
  assert.equal(t.jobs.jobs.get('job-x').state, 'queued');
  down = false;
  const second = await start();
  assert.equal(second.queued, true);
  assert.equal(pushes.length, 1);
  assert.equal((await t.run('job-x')).outcome, 'succeeded');
});

test('if the job cannot be read before it is claimed, the runner asks for the delivery to be retried', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  const broken = { ...t.jobs, readJobForWorker: async () => { throw new Error('database busy'); } };
  const out = await runAiJob({ jobId }, { jobs: broken, counter: t.counter, handlers: {}, now: () => T0, log: quiet });
  assert.equal(out.retry, true);
  assert.equal(t.jobs.jobs.get(jobId).state, 'queued');
  assert.equal(t.calls(), 0);
  // The retried delivery works.
  assert.equal((await t.run(jobId)).outcome, 'succeeded');
});

test('if a counter step fails, calls already taken are given back', async () => {
  const store = createCounterStore();
  const failing = {
    ...store,
    ensurePeriod: async (key, limit) => {
      if (key.startsWith('minute:')) throw new Error('database busy');
      return store.ensurePeriod(key, limit);
    },
  };
  const counter = createCallCounter({ store: failing });
  await assert.rejects(counter.reserve(T0));
  assert.equal(store.rows.get('day:2026-12-19').used, 0);
});

test('when time runs out before the AI call, the AI is not called and the call is given back', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  let clock = T0;
  const slowCounter = {
    reserve: async (now) => {
      const r = await t.counter.reserve(now);
      clock += 5 * MINUTE; // the reservation took longer than the job deadline
      return r;
    },
    release: (periods) => t.counter.release(periods),
  };
  const out = await runAiJob({ jobId }, {
    jobs: t.jobs, counter: slowCounter, handlers: { next_question: {
      isStillWanted: async () => true,
      call: async () => { throw new Error('must not be called'); },
      save: async () => {},
    } }, now: () => clock, log: quiet,
  });
  assert.equal(out.outcome, 'deadline_before_call');
  assert.equal(t.jobs.jobs.get(jobId).state, 'failed');
  assert.equal(t.counterStore.rows.get('minute:2026-12-19T10:00').used, 0);
});

// ---- job.status ----

const statusFor = async (job, { finished = [], requeued = [] } = {}) => {
  const handlers = {};
  // v1 job.status binds every user-facing job to its persisted parent session.
  const storedJob = { ...job, sessionId: job.sessionId ?? 's1' };
  registerSessionResolvers(
    { define: (name, fn) => { handlers[name] = fn; } },
    {
      checkTicketAccess: async () => ({ canView: true, canEdit: true }),
      canEditIssue: async () => ({ ok: true, data: { canEdit: true } }),
      revalidateSources: async () => ({ ok: true, data: { allSourcesVerified: true } }),
      deps: {
        store: {
          getSessionById: async ({ sessionId, siteId, ticketKey, ownerAccountId }) => ({
            id: sessionId,
            sessionId,
            siteId,
            ticketKey,
            ownerAccountId,
            status: 'active',
            version: 1,
            questions: [],
            clarity: {},
            deletedAt: null,
            expiresAt: null,
          }),
        },
        drafts: {},
        newId: () => 'id',
        requeue: async (jobId) => { requeued.push(jobId); },
        jobs: {
          getJob: async () => storedJob,
          finishJob: async (change) => { finished.push(change); return true; },
        },
      },
    },
  );
  return handlers['job.status']({
    context: { accountId: 'alice', cloudId: 'site-1', extension: { issue: { key: 'PI-1' } } },
    payload: { jobId: job.jobId },
  });
};

test('job.status reports a stuck running job as unconfirmed, with a safe error', async () => {
  const finished = [];
  const res = await statusFor({ jobId: 'j1', state: 'running', runningSeconds: 600 }, { finished });
  assert.equal(res.data.state, 'unconfirmed');
  assert.deepEqual(res.data.error, jobError('AI_UNCONFIRMED'));
  assert.equal(finished[0].state, 'unconfirmed');

  const running = await statusFor({ jobId: 'j2', state: 'running', runningSeconds: 30 });
  assert.equal(running.data.state, 'running');
  assert.equal(running.data.error, undefined);
});

test('job.status queues a job again when it has been queued too long, and only then', async () => {
  const requeued = [];
  const old = await statusFor({ jobId: 'j1', state: 'queued', ageSeconds: 300 }, { requeued });
  assert.equal(old.data.state, 'queued');
  assert.deepEqual(requeued, ['j1']);
  await statusFor({ jobId: 'j2', state: 'queued', ageSeconds: 5 }, { requeued });
  await statusFor({ jobId: 'j3', state: 'succeeded', ageSeconds: 300 }, { requeued });
  assert.deepEqual(requeued, ['j1']);
});

test('job.status gives failed jobs a safe error, never the stored text', async () => {
  const res = await statusFor({ jobId: 'j1', state: 'failed', errorCode: 'provider said: secret' });
  assert.deepEqual(res.data.error, jobError('AI_FAILED'));
  assert.doesNotMatch(JSON.stringify(res), /secret/);
  assert.equal((await statusFor({ jobId: 'j2', state: 'failed', errorCode: 'AI_LIMIT_REACHED' })).data.error.code, 'AI_LIMIT_REACHED');
});

// ---- The SQL does each step in one statement ----

test('the Forge SQL statements are single conditional updates', () => {
  const counter = readFileSync(new URL('../src/ai/callCounter.js', import.meta.url), 'utf8');
  assert.match(counter, /reserved_amount \+ 1 <= limit_amount/);
  const jobs = readFileSync(new URL('../src/db/jobStore.js', import.meta.url), 'utf8');
  assert.match(jobs, /WHERE job_id = \? AND state = 'queued'/);
  assert.match(jobs, /WHERE job_id = \? AND state = 'running'/);
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /queue: ai-job-queue/);
  assert.match(manifest, /handler: ai\/aiJobs\.aiJobConsumer\n\s+timeoutSeconds: 180/);
  assert.doesNotMatch(manifest, /webtrigger/);
});

// CodeRabbit on #178: a call the handler never sent is given back, and is not left "unconfirmed".
test('a call the handler reports as never sent is given back and can be tried again', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  t.setReply(async () => ({ ok: false, code: 'AI_FAILED', notSent: true }));
  const out = await t.run(jobId);
  assert.equal(out.outcome, 'deadline_before_call');
  const job = t.jobs.jobs.get(jobId);
  assert.equal(job.state, 'failed');
  assert.equal(job.errorCode, 'AI_FAILED');
  assert.equal(jobError(job.errorCode).retryable, true);
  assert.ok([...t.counterStore.rows.values()].every((row) => row.used === 0), 'the call was given back');
});

test('work that stopped being wanted just before sending is dropped and its call given back', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  t.setReply(async () => ({ ok: false, notSent: true, dropped: true }));
  const out = await t.run(jobId);
  assert.equal(out.outcome, 'dropped');
  const job = t.jobs.jobs.get(jobId);
  assert.equal(job.state, 'succeeded');
  assert.deepEqual(job.result, { type: 'next_question', dropped: true });
  assert.ok([...t.counterStore.rows.values()].every((row) => row.used === 0), 'the call was given back');
});

test('a failure after a request was sent stays counted', async () => {
  const t = setup();
  const { jobId } = await t.queue();
  t.setReply(async () => ({ ok: false, code: 'AI_FAILED' }));
  await t.run(jobId);
  assert.equal(t.jobs.jobs.get(jobId).state, 'failed');
  assert.ok([...t.counterStore.rows.values()].every((row) => row.used === 1), 'the call stays counted');
});
