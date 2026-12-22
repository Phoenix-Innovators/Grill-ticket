// BE-07 (#77): runs one queued AI job safely, outside the 25-second resolver limit.
//
// Rules (docs/backend-interfaces.md, Background jobs; #168):
// - A job is claimed once (queued -> running). A duplicate start or a repeated queue delivery
//   finds it already claimed and does nothing, so the AI is never called twice for one job.
// - Each call takes one call from the shared limits first (50 a day, 20 a minute).
//   Over the limit: AI_LIMIT_REACHED, and the AI is not called.
// - A timeout or any other unknown outcome is `unconfirmed`. It still counts against the limit
//   and is never retried automatically.
// - A call the handler reports as never sent (`notSent`: the deadline passed first, or the work stopped
//   being wanted just before sending) is given back: `failed` (it can be tried again) or `dropped`.
// - A failure saves nothing, so the last good result stays.
// - Work that was deleted, or is no longer wanted (for example, the session finished or a newer
//   turn started), is dropped: the AI is not called, or its late result is not saved.
// - A finished job never changes.
//
// The AI call and what each job saves are passed in per job type (`handlers`), so this file
// doesn't depend on the model code (#128) or the session rules (#169).

import { createCallCounter } from './callCounter.js';
import { JOB_DEADLINE_MS } from './limits.js';
import * as jobStore from '../db/jobStore.js';

export const JOB_ERRORS = {
  AI_FAILED: ["We couldn't create a response.", true],
  AI_UNCONFIRMED: ["We couldn't confirm the result.", false],
  AI_LIMIT_REACHED: ['The AI limit has been reached.', false],
};

/** The safe error the screen sees for a job's error code. Unknown codes become AI_FAILED. */
export function jobError(code) {
  const known = JOB_ERRORS[code] ? code : 'AI_FAILED';
  const [message, retryable] = JOB_ERRORS[known];
  return { code: known, message, retryable };
}

class DeadlineError extends Error {
  constructor() {
    super('Job deadline passed');
    this.name = 'DeadlineError';
  }
}

// Starts `operation` only if time is left, then stops waiting at the deadline.
// Waiting stops, but an operation already started may still finish (see #169 for cancellation).
const withDeadline = (operation, ms) => {
  if (!(ms > 0)) return Promise.reject(new DeadlineError());
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError()), ms);
  });
  return Promise.race([Promise.resolve().then(operation), deadline]).finally(() => clearTimeout(timer));
};

/**
 * @typedef {object} JobHandler
 * @property {(job: object) => Promise<boolean>} isStillWanted False if the work was deleted or replaced
 * @property {(job: object, options: {deadlineAt: number}) => Promise<{ok: boolean, result?: any, code?: string, notSent?: boolean, dropped?: boolean}>} call Calls the AI. `deadlineAt` (epoch ms) is the job's deadline; no request may start after it. `notSent` means nothing reached the AI; with `dropped`, the work was no longer wanted
 * @property {(job: object, result: any) => Promise<object|void>} save Saves the checked result
 * @property {(job: object) => boolean} [isReady] False if the call can't be made (checked before counting)
 */

/**
 * Runs one job. Never throws. Before a job is claimed, a failure returns `retry: true`, so the
 * consumer can ask the queue to deliver it again; after a claim, nothing is retried automatically.
 *
 * @param {{jobId: string}} message
 * @param {object} [deps]
 * @param {object} [deps.jobs] Job store (claimJob, finishJob, readJobForWorker)
 * @param {object} [deps.counter] Call counter (reserve, release)
 * @param {Object<string, JobHandler>} [deps.handlers] By job type
 * @param {() => number} [deps.now]
 * @param {number} [deps.deadlineMs]
 * @param {object} [deps.log]
 * @returns {Promise<{outcome: string, code?: string}>}
 */
export async function runAiJob(
  { jobId },
  {
    jobs = jobStore,
    counter = createCallCounter(),
    handlers = {},
    now = () => Date.now(),
    deadlineMs = JOB_DEADLINE_MS,
    log = console,
  } = {},
) {
  const startedAt = now();
  const left = () => deadlineMs - (now() - startedAt);

  let claimed = false;
  let sent = false;
  const finish = async (state, outcome, extra = {}) => {
    const changed = await jobs.finishJob({ jobId, state, ...extra });
    // Logs carry only the outcome and code, never ticket text or AI output.
    log.info?.('[ai job]', outcome, extra.errorCode || '');
    return changed ? { outcome, code: extra.errorCode } : { outcome: 'already_finished' };
  };

  try {
    const job = await jobs.readJobForWorker(jobId);
    if (!job) return { outcome: 'missing' };
    if (job.state !== 'queued' || !(await jobs.claimJob(jobId))) return { outcome: 'duplicate' };
    claimed = true;

    const handler = handlers[job.type];
    if (!handler) return await finish('failed', 'no_handler', { errorCode: 'AI_FAILED' });

    // Deleted or replaced work is dropped before the AI is called.
    if (job.deleted || !(await withDeadline(() => handler.isStillWanted(job), left()))) {
      return await finish('succeeded', 'dropped', { result: { type: job.type, dropped: true } });
    }

    // #169: a handler that can't call (for example, no API key) fails before a call is counted.
    if (handler.isReady && !handler.isReady(job)) return await finish('failed', 'not_ready', { errorCode: 'AI_FAILED' });

    const reservation = await counter.reserve(now());
    if (!reservation.ok) return await finish('failed', 'limit_reached', { errorCode: 'AI_LIMIT_REACHED' });

    if (!(left() > 0)) {
      // Out of time before the call: the AI was not called, so the call is given back.
      await counter.release(reservation.periods);
      return await finish('failed', 'deadline_before_call', { errorCode: 'AI_FAILED' });
    }
    sent = true;
    let reply;
    try {
      reply = await withDeadline(() => handler.call(job, { deadlineAt: startedAt + deadlineMs }), left());
    } catch {
      // A timeout or a thrown error: the call may have reached the AI, so the outcome is unknown.
      reply = { ok: false, code: 'AI_UNCONFIRMED' };
    }

    if (reply && !reply.ok && reply.notSent) {
      // Nothing reached the AI, so the call is given back.
      sent = false;
      await counter.release(reservation.periods);
      if (reply.dropped) return await finish('succeeded', 'dropped', { result: { type: job.type, dropped: true } });
      return await finish('failed', 'deadline_before_call', { errorCode: 'AI_FAILED' });
    }

    if (!reply || !reply.ok) {
      const code = reply?.code;
      if (code === 'AI_UNCONFIRMED') {
        return await finish('unconfirmed', 'unconfirmed', { errorCode: 'AI_UNCONFIRMED' });
      }
      return await finish('failed', 'failed', { errorCode: code === 'AI_LIMIT_REACHED' ? code : 'AI_FAILED' });
    }

    // A late result for work that was deleted or replaced while the AI was answering is not saved.
    const fresh = await jobs.readJobForWorker(jobId);
    if (!fresh || fresh.deleted || !(await withDeadline(() => handler.isStillWanted(job), left()))) {
      return await finish('succeeded', 'dropped_late', { result: { type: job.type, dropped: true } });
    }

    // #169: save may return a small, safe marker (for example { offerDraft: true } or { dropped: true }).
    const saved = await withDeadline(() => handler.save(job, reply.result), left());
    const marker = saved && typeof saved === 'object' ? saved : {};
    return await finish('succeeded', 'succeeded', { result: { ...marker, type: job.type } });
  } catch (err) {
    if (!claimed) {
      // Nothing was claimed and the AI was not called, so the queue can safely deliver it again.
      log.warn?.('[ai job] could not start, asking the queue to retry', err?.name);
      return { outcome: 'not_started', retry: true };
    }
    // After the AI may have been called, the outcome is unknown. Before that, it simply failed.
    const state = sent ? 'unconfirmed' : 'failed';
    const errorCode = sent ? 'AI_UNCONFIRMED' : 'AI_FAILED';
    try {
      return await finish(state, `error_${state}`, { errorCode });
    } catch {
      log.warn?.('[ai job] could not record the outcome', err?.name);
      return { outcome: 'not_recorded' };
    }
  }
}
