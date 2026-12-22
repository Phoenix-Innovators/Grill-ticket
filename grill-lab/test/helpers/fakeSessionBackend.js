// Shared by the resolver tests and the live-backend screen tests (#118):
// the BE-03a session resolvers with in-memory stores instead of Forge SQL.
import { registerSessionResolvers } from '../../src/resolvers/session.js';

// A fake Forge SQL store with the same functions and rules as src/db/sessionStore.js.
export const createFakeStore = () => {
  const sessions = new Map();
  const notFound = () => Object.assign(new Error('Session not found'), { code: 'NOT_FOUND' });
  const copy = (s) => JSON.parse(JSON.stringify(s));

  // SEC-04: Mirror database session lifecycle restrictions.
  const isAvailable = (session) => {
    if (!session || session.deletedAt !== null) {
      return false;
    }
    if (session.expiresAt === null) {
      return true;
    }
    const expiresAt = new Date(session.expiresAt).getTime();
    return Number.isFinite(expiresAt) && expiresAt > Date.now();
  };

  return {
    sessions,
    async findActiveOrPausedSession({ siteId, ticketKey, ownerAccountId }) {
      const found = [...sessions.values()].find((s) =>
        isAvailable(s) &&
        s.siteId === siteId &&
        s.ticketKey === ticketKey &&
        s.ownerAccountId === ownerAccountId &&
        ['active', 'paused'].includes(s.status)
      );
      return found ? copy(found) : null;
    },
    async findLatestSession({ siteId, ticketKey, ownerAccountId }) {
      const mine = [...sessions.values()].filter((s) =>
        isAvailable(s) &&
        s.siteId === siteId &&
        s.ticketKey === ticketKey &&
        s.ownerAccountId === ownerAccountId
      );
      return mine.length ? copy(mine[mine.length - 1]) : null;
    },
    async getSessionById({ sessionId, siteId, ticketKey, ownerAccountId }) {
      const s = sessions.get(sessionId);
      if (
        !isAvailable(s) ||
        s.siteId !== siteId ||
        s.ticketKey !== ticketKey ||
        s.ownerAccountId !== ownerAccountId
      ) {
        throw notFound();
      }
      return copy(s);
    },
    async createSession(session) {
      const questions = session.questions || [];
      sessions.set(session.sessionId, {
        deletedAt: null,
        expiresAt: null,
        id: session.sessionId,
        siteId: session.siteId,
        ticketKey: session.ticketKey,
        ownerAccountId: session.ownerAccountId,
        status: session.status,
        version: session.version ?? 1,
        currentQuestionId: questions[0]?.id ?? null,
        clarity: {},
        questions,
      });
      return copy(sessions.get(session.sessionId));
    },
    async updateSessionWithVersion({
      sessionId,
      siteId,
      ticketKey,
      ownerAccountId,
      expectedVersion,
      status,
      currentQuestionId,
      clarity,
      questions,
    }) {
      const s = sessions.get(sessionId);
      if (
        !isAvailable(s) ||
        s.siteId !== siteId ||
        s.ticketKey !== ticketKey ||
        s.ownerAccountId !== ownerAccountId
      ) {
        throw notFound();
      }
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
      // Preserve persisted session linkage for protected job access checks.
      return { jobId: j.jobId, sessionId: j.input?.sessionId, state: j.state, result: j.result };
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
// Keep the production guard wired by default so legacy tests still exercise the
// current authorization path. Explicit null disables a dependency for negative tests.
export const setup = ({
  access = { canView: true, canEdit: true },
  canEditIssue,
  revalidateSources,
} = {}) => {
  const handlers = {};
  const resolver = { define: (name, fn) => { handlers[name] = fn; } };
  const store = createFakeStore();
  const jobs = createFakeJobs();
  const drafts = createFakeDrafts();
  let counter = 0;
  const accessFor = typeof access === 'function' ? access : () => access;
  const defaultCanEditIssue = async (context) => {
    const result = accessFor(context.accountId);
    if (result?.canView === true && result?.canEdit === true) {
      return { ok: true, data: { canEdit: true } };
    }
    if (result?.canView === true && result?.canEdit === false) {
      return { ok: false, error: { code: 'NOT_ALLOWED' } };
    }
    return { ok: false, error: { code: 'ACCESS_DENIED' } };
  };
  const defaultRevalidateSources = async () => ({
    ok: true,
    data: { allSourcesVerified: true },
  });
  registerSessionResolvers(resolver, {
    checkTicketAccess: async (context) => accessFor(context.accountId),
    canEditIssue: canEditIssue === undefined ? defaultCanEditIssue : canEditIssue,
    revalidateSources: revalidateSources === undefined ? defaultRevalidateSources : revalidateSources,
    deps: { store, jobs, drafts, newId: () => `id-${(counter += 1)}` },
  });
  const as = (accountId, issueKey = 'PI-1') => (operation, payload) =>
    handlers[operation]({ context: { accountId, cloudId: 'site-1', extension: { issue: { key: issueKey } } }, payload });
  return { as, store, jobs, drafts, handlers };
};
