// BE-07 (#77): starts AI jobs on a Forge queue and runs them in the queue consumer.
// The resolver only saves the job and queues it, so the screen never waits on the AI.
// The consumer has its own time limit (manifest `timeoutSeconds`), longer than the job deadline.
// A job that is still queued can always be queued again: the worker claims each job only once.

import crypto from 'node:crypto';
import { Queue } from '@forge/events';
import * as jobStore from '../db/jobStore.js';
import { runAiJob } from './jobRunner.js';
import { aiConfig } from './aiConfig.js';
import { createAiHandlers } from './aiHandlers.js';

export const AI_JOB_QUEUE = 'ai-job-queue';

/**
 * Job handlers by job type. Empty until the real AI work is connected (#169, after #128),
 * so any AI job queued before then fails safely with AI_FAILED.
 */
export const AI_JOB_HANDLERS = {};

/** Puts a job on the queue. Safe to repeat: the worker claims each job only once. */
export async function enqueueAiJob(jobId, { queue = new Queue({ key: AI_JOB_QUEUE }) } = {}) {
  await queue.push({ body: { jobId } });
}

/**
 * Saves the job (once per idempotency key) and queues it.
 * Repeating the same work returns the existing job. If that job is still queued, it is queued
 * again, so a job whose first queueing was lost can always be recovered. Returns { jobId, created }.
 * If queueing fails, the job stays queued (it may or may not have reached the queue) and the
 * error is passed on: repeating the start, or `job.status`, queues it again.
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
  if (saved.created || saved.state === 'queued') {
    await enqueueAiJob(saved.jobId, { queue });
  }
  return { jobId: saved.jobId, created: saved.created };
}

/**
 * Forge queue consumer. A failure before the job is claimed is thrown, so the platform delivers
 * the job again; nothing has called the AI yet. After a claim, it never throws.
 */
export const aiJobConsumer = async (event) => {
  const jobId = event?.body?.jobId ?? event?.payload?.jobId;
  if (typeof jobId !== 'string' || !jobId) return { outcome: 'missing' };
  // With AI_ENABLED off, a job that was queued has no handler and fails safely with AI_FAILED.
  const handlers = aiConfig().enabled ? { ...AI_JOB_HANDLERS, ...createAiHandlers() } : AI_JOB_HANDLERS;
  const result = await runAiJob({ jobId }, { handlers });
  if (result.retry) throw new Error('AI job could not start; retrying delivery');
  return result;
};
