// #169: an in-memory job store with the same rules as src/db/jobStore.js, for the AI tests.
// Job store with the same rules as src/db/jobStore.js: one job per idempotency key, claim only from
// queued, finish only from running, and listJobsByKeyPrefix newest first.
export const createJobs = () => {
  const jobs = new Map();
  let seq = 0;
  const view = (j) => ({ jobId: j.jobId, state: j.state, key: j.idempotencyKey, result: j.result ?? null });
  return {
    jobs,
    async createQueuedJob({ jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey, input }) {
      const existing = [...jobs.values()].find((j) => j.siteId === siteId && j.idempotencyKey === idempotencyKey);
      if (existing) return { jobId: existing.jobId, created: false, state: existing.state };
      seq += 1;
      jobs.set(jobId, { jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey, input, state: 'queued', deleted: false, seq });
      return { jobId, created: true, state: 'queued' };
    },
    // Like the real store, a finished job's key is its own id, so it never matches turn: or draft:.
    async createSucceededJob({ jobId, siteId, ticketKey, ownerAccountId, type, input }) {
      seq += 1;
      jobs.set(jobId, { jobId, siteId, ticketKey, ownerAccountId, type, idempotencyKey: jobId, input, state: 'succeeded', result: { type }, deleted: false, seq });
      return jobId;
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
      if (!j) return null;
      const { jobId: id, siteId, ticketKey, ownerAccountId, type, state, input, deleted } = j;
      return { jobId: id, siteId, ticketKey, ownerAccountId, type, state, input, deleted };
    },
    async getJob({ jobId, siteId, ticketKey, ownerAccountId }) {
      const j = jobs.get(jobId);
      if (!j || j.siteId !== siteId || j.ticketKey !== ticketKey || j.ownerAccountId !== ownerAccountId) {
        throw Object.assign(new Error('Job not found'), { code: 'NOT_FOUND' });
      }
      // Like the real store (SEC-04): the job's own session id, from its saved input.
      return { jobId: j.jobId, sessionId: j.input?.sessionId, state: j.state, result: j.result ?? null, errorCode: j.errorCode, ageSeconds: 0, runningSeconds: 0 };
    },
    async listJobsByKeyPrefix({ siteId, ticketKey, ownerAccountId, prefix }) {
      return [...jobs.values()]
        .filter((j) => j.siteId === siteId && j.ticketKey === ticketKey && j.ownerAccountId === ownerAccountId && !j.deleted
          && j.idempotencyKey.startsWith(prefix))
        .sort((a, b) => b.seq - a.seq)
        .map(view);
    },
    byKey(key) {
      return [...jobs.values()].find((j) => j.idempotencyKey === key);
    },
  };
};
