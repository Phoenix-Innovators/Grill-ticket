// BE-07 (#77): limits for AI work in v1.
// v1 uses OpenRouter's free models (#63), so there is no spending budget (#76 is closed).
// The limit that matters is the number of calls: 50 a day and 20 a minute, shared by everyone.
// The time limits follow D05 (90 seconds per call, two minutes per job). Confirm them with the AI Lead.

export const CALLS_PER_MINUTE = 20;
export const CALLS_PER_DAY = 50;

/** The whole job, including the AI call and saving the result, must finish within this time. */
export const JOB_DEADLINE_MS = 2 * 60 * 1000;

/** A job still "running" this long after it started is treated as unconfirmed. */
export const STUCK_AFTER_MS = JOB_DEADLINE_MS + 60 * 1000;

/** A job still queued this long is queued again (its first queueing may have been lost). */
export const REQUEUE_AFTER_MS = 60 * 1000;

/** All calls share one OpenRouter key, so they share one counter. */
export const CALL_COUNTER_SCOPE = 'openrouter';

/** Counter keys for the minute and the UTC day of `now`. OpenRouter's daily limit resets at midnight UTC. */
export function periodKeys(now) {
  const iso = new Date(now).toISOString(); // 2026-12-19T22:31:05.123Z
  return [
    { key: `day:${iso.slice(0, 10)}`, limit: CALLS_PER_DAY },
    { key: `minute:${iso.slice(0, 16)}`, limit: CALLS_PER_MINUTE },
  ];
}
