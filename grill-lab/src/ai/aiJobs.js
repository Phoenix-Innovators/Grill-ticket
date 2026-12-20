// BE-07 (#77): starts AI jobs on a Forge queue and runs them in the queue consumer.
// The resolver only saves the job and queues it, so the screen never waits on the AI.
// The consumer has its own time limit (manifest `timeoutSeconds`), longer than the job deadline.

import crypto from 'node:crypto';
import { Queue } from '@forge/events';
import * as jobStore from '../db/jobStore.js';
import { runAiJob } from './jobRunner.js';

export const AI_JOB_QUEUE = 'ai-job-queue';

/**
 * Job handlers by job type. Empty until the real AI work is connected (#169, after #128),
 * so any AI job queued before then fails safely with AI_FAILED.
 */
export const AI_JOB_HANDLERS = {};

/**
 * Saves the job (once per idempotency key) and queues it.
 * Repeating the same work returns the existing job and queues nothing new.
 * Returns { jobId, created }.
 */
export async function startAiJob(
  { siteId, ticketKey, ownerAccountId, type, idempotencyKey, input },
  { jobs = jobStore, queue = new Queue({ key: AI_JOB_QUEUE }), newId = () => crypto.randomUUID() } = {},
) {
  const saved = await jobs.createQueuedJob({
    jobId: newId(),
    siteId,
    ticketKey,
    ownerAccountId,
    type,
    idempotencyKey,
    input,
  });
  if (!saved.created) return saved;
  try {
    await queue.push({ body: { jobId: saved.jobId } });
  } catch (err) {
    // The AI was never called, so the job can safely be marked failed and started again.
    if (await jobs.claimJob(saved.jobId)) {
      await jobs.finishJob({ jobId: saved.jobId, state: 'failed', errorCode: 'AI_FAILED' });
    }
    throw err;
  }
  return saved;
}

/** Forge queue consumer. Never throws, so the platform doesn't redeliver a job that may have run. */
export const aiJobConsumer = async (event) => {
  const jobId = event?.body?.jobId ?? event?.payload?.jobId;
  if (typeof jobId !== 'string' || !jobId) return { outcome: 'missing' };
  return runAiJob({ jobId }, { handlers: AI_JOB_HANDLERS });
};
