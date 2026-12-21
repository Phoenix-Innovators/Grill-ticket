// Shared by the resolver tests and the live-backend screen tests (#118):
// the BE-03a session resolvers with in-memory stores instead of Forge SQL.
import { registerSessionResolvers } from '../../src/resolvers/session.js';

// A fake Forge SQL store with the same functions and rules as src/db/sessionStore.js.
export const createFakeStore = () => {
  const sessions = new Map();
  const notFound = () => Object.assign(new Error('Session not found'), { code: 'NOT_FOUND' });
  const copy = (s) => JSON.parse(JSON.stringify(s));
  return {
    sessions,
    async findActiveOrPausedSession({ siteId, ticketKey, ownerAccountId }) {
      const found = [...sessions.values()].find((s) => s.siteId === siteId && s.ticketKey === ticketKey
        && s.ownerAccountId === ownerAccountId && ['active', 'paused'].includes(s.status));
      return found ? copy(found) : null;
    },
    async findLatestSession({ siteId, ticketKey, ownerAccountId }) {
      const mine = [...sessions.values()].filter((s) => s.siteId === siteId && s.ticketKey === ticketKey
        && s.ownerAccountId === ownerAccountId);
      return mine.length ? copy(mine[mine.length - 1]) : null;
    },
    async getSessionById({ sessionId, siteId, ownerAccountId }) {
      const s = sessions.get(sessionId);
      if (!s || s.siteId !== siteId || s.ownerAccountId !== ownerAccountId) throw notFound();
      return copy(s);
    },
    async createSession(session) {
      const questions = session.questions || [];
      sessions.set(session.sessionId, {
        id: session.sessionId, siteId: session.siteId, ticketKey: session.ticketKey,
        ownerAccountId: session.ownerAccountId, status: session.status, version: session.version ?? 1,
        currentQuestionId: questions[0]?.id ?? null, clarity: {}, questions,
      });
      return copy(sessions.get(session.sessionId));
    },
    async updateSessionWithVersion({ sessionId, siteId, ownerAccountId, expectedVersion, status, currentQuestionId, clarity, questions }) {
      const s = sessions.get(sessionId);
      if (!s || s.siteId !== siteId || s.ownerAccountId !== ownerAccountId) throw notFound();
      if (s.version !== expectedVersion) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
      Object.assign(s, { status, currentQuestionId, clarity, version: expectedVersion + 1 });
      if (questions) s.questions = questions;
      return copy(s);
    },
  };
};

export const createFakeJobs = () => {
  const jobs = new Map();
  return {
    jobs,
    async createSucceededJob(job) {
      jobs.set(job.jobId, { ...job, state: 'succeeded', result: { type: job.type } });
      return job.jobId;
    },
    async getJob({ jobId, siteId, ticketKey, ownerAccountId }) {
      const j = jobs.get(jobId);
      if (!j || j.siteId !== siteId || j.ticketKey !== ticketKey || j.ownerAccountId !== ownerAccountId) {
        throw Object.assign(new Error('Job not found'), { code: 'NOT_FOUND' });
      }
      return { jobId: j.jobId, state: j.state, result: j.result };
    },
  };
};

export const createFakeDrafts = () => {
  const rows = [];
  return {
    rows,
    async saveDraft(draft) {
      const version = rows.filter((r) => r.sessionId === draft.sessionId && r.ownerAccountId === draft.ownerAccountId).length + 1;
      rows.push({ ...draft, version });
      return { ...draft, version };
    },
    async getLatestDraft({ siteId, ticketKey, ownerAccountId, sessionId }) {
      const mine = rows.filter((r) => r.siteId === siteId && r.ticketKey === ticketKey
        && r.ownerAccountId === ownerAccountId && r.sessionId === sessionId);
      if (!mine.length) throw Object.assign(new Error('Draft not found'), { code: 'NOT_FOUND' });
      return JSON.parse(JSON.stringify(mine[mine.length - 1]));
    },
  };
};

// Registers the resolvers on a fake Forge Resolver and returns a caller for each user.
export const setup = ({ access = { canView: true, canEdit: true } } = {}) => {
  const handlers = {};
  const resolver = { define: (name, fn) => { handlers[name] = fn; } };
  const store = createFakeStore();
  const jobs = createFakeJobs();
  const drafts = createFakeDrafts();
  let counter = 0;
  const accessFor = typeof access === 'function' ? access : () => access;
  registerSessionResolvers(resolver, {
    checkTicketAccess: async (context) => accessFor(context.accountId),
    deps: { store, jobs, drafts, newId: () => `id-${(counter += 1)}` },
  });
  const as = (accountId, issueKey = 'PI-1') => (operation, payload) =>
    handlers[operation]({ context: { accountId, cloudId: 'site-1', extension: { issue: { key: issueKey } } }, payload });
  return { as, store, jobs, drafts, handlers };
};

