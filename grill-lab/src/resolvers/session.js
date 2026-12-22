// BE-03a (#165), PR 1: Grill session resolvers backed by Forge SQL.
// Follows the Grill session and job operations in docs/backend-interfaces.md:
//   panel.open -> { canEdit, session }
//   session.start -> { sessionId, jobId }      (resumes an active or paused session)
//   session.answer / session.skip -> { version, jobId }
//   session.get, session.revisit, session.pause, session.finish, job.status
//   criteria.draft -> { jobId }   criteria.getDraft -> { version, sessionId, criteria, openDecisions }
//   (a draft belongs to one session; criteria.draft reuses the session's draft if it has one)
// With AI_ENABLED off, questions and criteria come from fixed lists, and each job is saved as finished.
// With it on (#169), session.start, answer, skip and criteria.draft queue AI jobs (see the job rules below).
// With AI_REAL_TICKETS also on (#177), each of those reads the open ticket as the user before saving anything,
// and the job carries its filtered title and description; otherwise the AI gets the fixed demo ticket.
// Request receipts are v2 (moved Dec 18, 2026), so they are not used here.

import crypto from 'node:crypto';
import * as sessionStore from '../db/sessionStore.js';
import * as jobStore from '../db/jobStore.js';
import * as draftStore from '../db/draftStore.js';
import {
  answerQuestion,
  finishSession,
  pauseSession,
  resumeSession,
  revisitQuestion,
  SESSION_STATUS,
  skipQuestion,
  toView,
} from '../grill/session.js';
import { buildPlaceholderDraft } from '../grill/placeholderCriteria.js';
import { buildPlaceholderQuestions, clarityFor } from '../grill/placeholderQuestions.js';
import { jobError } from '../ai/jobRunner.js';
import { REQUEUE_AFTER_MS, STUCK_AFTER_MS } from '../ai/limits.js';
import { enqueueAiJob, startAiJob } from '../ai/aiJobs.js';
import { aiConfig } from '../ai/aiConfig.js';
import { createSessionAccessChecker } from '../permissions/sessionAccess.mjs';
import { fromJiraRead, filterForAI } from '../sources/jira-source.js';

// Fixed messages only: nothing from the ticket, the answers or the error itself reaches the screen.
const ERRORS = {
  ACCESS_DENIED: ['Ticket access could not be confirmed.', false],
  NOT_FOUND: ["This saved work isn't available.", false],
  CONFLICT: ['Your session changed. Reload to continue.', false],
  INVALID_INPUT: ['Check your input and try again.', false],
  SAVE_FAILED: ["Your change wasn't saved.", true],
  // #177: the open ticket couldn't be read as the user. Nothing was saved.
  NOT_CONNECTED: ['Allow Grill Lab to access Jira to continue.', false],
  SOURCE_UNAVAILABLE: ['The ticket could not be read. Try again.', true],
};

const CODE_ALIASES = { UNAUTHORIZED: 'ACCESS_DENIED', FORBIDDEN: 'ACCESS_DENIED' };

class AccessError extends Error {
  constructor() {
    super('Access denied');
    this.code = 'ACCESS_DENIED';
  }
}

const fail = (code) => {
  const [message, retryable] = ERRORS[code];
  return { ok: false, error: { code, message, retryable } };
};

const toFailure = (operation, err) => {
  const code = CODE_ALIASES[err?.code] || err?.code;
  if (ERRORS[code]) return fail(code);
  // Unexpected: log only the error's type, never its message, which could hold ticket text.
  console.error('[session resolver error]', operation, err?.name, err?.code);
  return fail('SAVE_FAILED');
};

const realDeps = () => ({
  store: sessionStore,
  jobs: jobStore,
  drafts: draftStore,
  newId: () => crypto.randomUUID(),
  requeue: (jobId) => enqueueAiJob(jobId),
  // #169: with AI_ENABLED off (the default) the fixed placeholder questions and criteria are used.
  ai: { enabled: () => aiConfig().enabled, realTickets: () => aiConfig().realTickets, startJob: startAiJob },
});

const AREAS = ['goal', 'behavior', 'dependencies', 'constraints', 'definition_of_done'];
const defaultClarity = () => AREAS.map((area) => ({ area, state: 'needs_attention' }));

/**
 * @param {object} resolver A Forge Resolver
 * @param {object} options
 * @param {(context: object) => Promise<{canView: boolean, canEdit: boolean}>} options.checkTicketAccess
 * @param {(context: object) => Promise<object>} [options.canEditIssue] Fresh asUser issue+permission check
 * @param {(input: object) => Promise<object>} [options.revalidateSources] Restricted-source revalidation
 * @param {(context: object) => Promise<object>} [options.readTicket] #177: reads the open issue as the user
 * @param {object} [options.deps] Replaceable store, jobs, drafts and id maker, for tests
 */
export function registerSessionResolvers(
  resolver,
  { checkTicketAccess, canEditIssue, revalidateSources, readTicket, deps = realDeps() },
) {
  const { store, jobs, drafts, newId, requeue } = deps;
  const ai = deps.ai ?? { enabled: () => false, startJob: null };
  const guardReady = () =>
    typeof canEditIssue === 'function' && typeof revalidateSources === 'function';


  // SEC-04: derive caller identity only from trusted Forge context.
  const caller = (context) => {
    const siteId = context?.cloudId;
    const ticketKey = context?.extension?.issue?.key;
    const ownerAccountId = context?.accountId;

    if (
      typeof siteId !== 'string' ||
      !siteId.trim() ||
      typeof ownerAccountId !== 'string' ||
      !ownerAccountId.trim() ||
      typeof ticketKey !== 'string' ||
      !/^[A-Z][A-Z0-9_]*-\d+$/.test(ticketKey)
    ) {
      throw new AccessError();
    }

    return {
      accountId: ownerAccountId,
      siteId,
      ticketKey,
      ownerAccountId
    };
  };


 
  const ticketAccess = async (context) => {
    // When the shared permission checker is injected, use it directly so the
    // session guard can reuse its result without another Jira request.
    if (typeof canEditIssue === 'function') {
      const permission = await canEditIssue(context);
      if (permission?.ok === true && permission?.data?.canEdit === true) {
        return { canView: true, canEdit: true, permission };
      }
      if (permission?.ok === false && permission?.error?.code === 'NOT_ALLOWED') {
        return { canView: true, canEdit: false, permission };
      }
      return { canView: false, canEdit: false, permission };
    }
    return { ...(await checkTicketAccess(context)), permission: null };
  };

  const requireEdit = async (context) => {
    const who = caller(context);
    const access = await ticketAccess(context);
    if (access?.canView !== true || access?.canEdit !== true) {
      throw new AccessError();
    }
    return { who, access };
  };

  // #177: with AI_REAL_TICKETS on, the open ticket's title and description, read now as the user and
  // filtered (BE-02), for the job to send instead of the demo ticket. Called before anything is saved, so a
  // ticket that can't be read changes nothing. Returns null when real tickets are off.
  const codeError = (code) => Object.assign(new Error(), { code });
  const ticketSnapshot = async (context, who) => {
    if (!ai.enabled() || ai.realTickets?.() !== true) return null;
    if (typeof readTicket !== 'function') throw codeError('SOURCE_UNAVAILABLE');
    const result = await readTicket(context);
    if (!result?.ok) {
      const code = result?.error?.code;
      if (code === 'ACCESS_DENIED') throw new AccessError();
      throw codeError(code === 'NOT_CONNECTED' ? 'NOT_CONNECTED' : 'SOURCE_UNAVAILABLE');
    }
    const issueId = context?.extension?.issue?.id;
    try {
      // The record must be the issue open in Jira (its id comes from the Forge context, not the payload).
      const filtered = filterForAI(fromJiraRead(result), {
        canEdit: true,
        accountId: who.accountId,
        siteId: who.siteId,
        sourceId: `jira-${issueId}`,
      });
      return { title: filtered.title, description: filtered.description };
    } catch {
      throw codeError('SOURCE_UNAVAILABLE');
    }
  };


  // With AI on, the clarity comes from the AI's last answer. The placeholder map only fits placeholder questions.
  const storedClarity = (session) => (Array.isArray(session.clarity) && session.clarity.length ? session.clarity : defaultClarity());
  const clarityOf = (session) => (ai.enabled() ? storedClarity(session) : clarityFor(session));
  const view = (session) => ({ ...toView(session), clarity: clarityOf(session) });

  // Loads the caller's own session for this ticket. Missing and not-yours look the same.
  const loadOwn = async (who, sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    
    const session = await store.getSessionById({
      sessionId,
      siteId: who.siteId,
      ticketKey: who.ticketKey,
      ownerAccountId: who.ownerAccountId
    });

    if (session.ticketKey !== who.ticketKey) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    return session;
  };

  const requireSessionAccess = async (context, session, who, permission) => {
    // Security dependencies are mandatory: a wiring regression must deny access,
    // not silently fall back to weaker ticket-only checks.
    if (!guardReady()) throw new AccessError();
    // Reuses the same fresh permission result as ticket access; no extra Jira call.
    const result = await createSessionAccessChecker({
      canEditIssue: async () => permission,
      revalidateSources,
    })({ context, session, identity: who, sourceIds: [] });
    if (result?.ok !== true) {
      if (result?.error?.code === 'NOT_FOUND') throw Object.assign(new Error(), { code: 'NOT_FOUND' });
      throw new AccessError();
    }
  };

  // Used where there is no saved session yet, such as creating a new session.
  // The ticket permission result is already fresh, so this only checks the
  // restricted-source associations that the ticket check cannot verify.
  const requireSourceVerification = async (context, who, session = {}, permission) => {
    if (!guardReady()) throw new AccessError();
    if (permission?.ok !== true || permission?.data?.canEdit !== true) throw new AccessError();
    const result = await revalidateSources({
      context,
      session,
      identity: who,
      sourceIds: [],
    });
    if (result?.ok !== true || result?.data?.allSourcesVerified !== true) {
      throw new AccessError();
    }
  };

  const loadOwnForAccessWith = async (context, sessionId, who, access, permission) => {
    const session = await loadOwn(who, sessionId);
    await requireSessionAccess(context, session, who, permission ?? access?.permission);
    return { who, session };
  };

  const loadOwnForAccess = async (context, sessionId) => {
    const { who, access } = await requireEdit(context);
    return loadOwnForAccessWith(context, sessionId, who, access, access.permission);
  };

  const requireVersion = (session, version) => {
    if (version !== session.version) throw Object.assign(new Error(), { code: 'CONFLICT' });
  };

  const save = (who, current, next) =>
    store.updateSessionWithVersion({
      sessionId: current.id,
      siteId: who.siteId,
       ticketKey: who.ticketKey,
      ownerAccountId: who.ownerAccountId,
      expectedVersion: current.version,
      status: next.status,
      currentQuestionId: next.currentQuestionId,
      clarity: ai.enabled() ? storedClarity(current) : clarityFor(next),
      questions: next.questions,
    });

  // PR 1: the work is already saved when the job is recorded, so the job is saved as finished.
  const finishedJob = (type, who, requestId, sessionId) =>
    jobs.createSucceededJob({
      jobId: newId(),
      siteId: who.siteId,
      ticketKey: who.ticketKey,
      ownerAccountId: who.ownerAccountId,
      type,
      requestId,
      input: { sessionId },
    });

  // #169: real AI jobs, following docs/backend-interfaces.md, Background jobs, rule 6 (#168).
  // Keys: `turn:{sessionId}:{version}:{attempt}` and `draft:{sessionId}:{attempt}`. The unique key means a
  // race between two requests saves one job, and both get it. The job holds only the session id and
  // version: the worker rebuilds the request from the saved session, so no answers are copied into jobs.
  const attemptOf = (key) => Number(key.split(':').pop());
  const versionOf = (key) => Number(key.split(':')[2]);
  const listJobs = (who, prefix) =>
    jobs.listJobsByKeyPrefix({ siteId: who.siteId, ticketKey: who.ticketKey, ownerAccountId: who.ownerAccountId, prefix });
  const queueAi = async (who, type, idempotencyKey, session, ticket = null) => {
    const { jobId } = await ai.startJob({
      siteId: who.siteId,
      ticketKey: who.ticketKey,
      ownerAccountId: who.ownerAccountId,
      type,
      idempotencyKey,
      input: { sessionId: session.id, sessionVersion: session.version, ...(ticket ? { ticket } : {}) },
    });
    return jobId;
  };
  // A new turn for the session's current version: the next attempt after any that failed.
  const newTurn = (who, session, turns, ticket) => {
    const sameVersion = turns.filter((t) => versionOf(t.key) === session.version);
    const attempt = Math.max(0, ...sameVersion.map((t) => attemptOf(t.key))) + 1;
    if (attempt > MAX_ATTEMPTS_PER_TURN) return sameVersion[0].jobId;
    return queueAi(who, 'question', `turn:${session.id}:${session.version}:${attempt}`, session, ticket);
  };
  const aiAsks = (session) => ai.enabled() && session.status === SESSION_STATUS.ACTIVE;
  // Forge SQL has no transactions, so a save cut off half way could leave currentQuestionId pointing at a
  // question that was never stored. That counts as no question, so the AI is asked again instead of stalling.
  const hasOpenQuestion = (session) =>
    Boolean(session.currentQuestionId) && session.questions.some((q) => q.id === session.currentQuestionId);
  // A turn or draft that failed this many times is returned as it is instead of trying again.
  const MAX_ATTEMPTS_PER_TURN = 3;

  // session.start changes nothing the AI needs, so it reuses a turn when it can (rule 6, second point).
  const startTurn = async (who, requestId, session, ticket) => {
    if (!aiAsks(session)) return finishedJob('question', who, requestId, session.id);
    const turns = await listJobs(who, `turn:${session.id}:`); // newest first
    const pending = turns.find((t) => t.state === 'queued' || t.state === 'running');
    if (pending) return pending.jobId;
    if (hasOpenQuestion(session)) {
      const asked = turns.find((t) => t.state === 'succeeded');
      return asked ? asked.jobId : finishedJob('question', who, requestId, session.id);
    }
    // The AI already said enough is known (offer_draft): return that turn, so Start doesn't ask again.
    if (turns[0]?.state === 'succeeded' && turns[0].result?.offerDraft) return turns[0].jobId;
    const latest = turns.find((t) => versionOf(t.key) === session.version);
    if (latest && latest.state !== 'failed') return latest.jobId; // unconfirmed is returned as it is
    return newTurn(who, session, turns, ticket);
  };

  // session.answer and session.skip change the version, so they start a new turn (rule 6, first point).
  // If a question is still open (after answering a revisited one), it is shown first and no turn starts.
  const answerTurn = async (who, requestId, session, ticket) => {
    if (!aiAsks(session) || hasOpenQuestion(session)) return finishedJob('question', who, requestId, session.id);
    return newTurn(who, session, await listJobs(who, `turn:${session.id}:`), ticket);
  };

  const define = (operation, handler) =>
    resolver.define(operation, async ({ context, payload = {} }) => {
      try {
        return await handler(context, payload);
      } catch (err) {
        return toFailure(operation, err);
      }
    });

  const changed = (data) => ({ ok: true, data, nextRequestId: newId() });

  
  define('panel.open', async (context) => {
    const who = caller(context);
    const access = await ticketAccess(context);

    if (access?.canView !== true) {
      throw new AccessError();
    }

    let session = null;

    if (access.canEdit === true) {
      const found = await store.findLatestSession(who);

      if (found) {
        // Saved session metadata stays private to a caller whose current
        // Jira permission and restricted sources can still be verified.
        await requireSessionAccess(context, found, who, access.permission);
        session = {
          id: found.id,
          status: found.status,
          version: found.version
        };
      }
    }

    return changed({
      canEdit: access.canEdit === true,
      session,
      // Tells the screen whether questions come from the AI or are sample data.
      aiMode: ai.enabled(),
      // #177: the AI reads this ticket (true) or uses the built-in sample ticket (false).
      aiRealTickets: ai.enabled() && ai.realTickets?.() === true,
    });
  });


  define('session.start', async (context, payload) => {
    const { who, access } = await requireEdit(context);
    const ticket = await ticketSnapshot(context, who); // #177: before anything is saved
    const existing = await store.findActiveOrPausedSession(who);
    let session = existing;
    if (existing) {
      await requireSessionAccess(context, existing, who, access.permission);
    } else {
      // No saved session exists yet, so ownership checks do not apply. Still
      // fail closed before creating one if restricted sources are unverifiable.
      await requireSourceVerification(context, who, {}, access.permission);
    }
    if (existing && existing.status === SESSION_STATUS.PAUSED) {
      session = await save(who, existing, resumeSession(existing));
    }
    // A session saved without its questions (an older failed save) gets them now, so Start can recover.
    // With AI on, a session starts with no questions: the AI asks the first one.
    if (session && session.questions.length === 0 && !ai.enabled()) {
      const questions = buildPlaceholderQuestions(newId);
      session = await save(who, session, { ...session, questions, currentQuestionId: questions[0].id });
    }
    if (!session) {
      session = await store.createSession({
        sessionId: newId(),
        siteId: who.siteId,
        ticketKey: who.ticketKey,
        ownerAccountId: who.ownerAccountId,
        status: SESSION_STATUS.ACTIVE,
        version: 1,
        questions: ai.enabled() ? [] : buildPlaceholderQuestions(newId),
      });
    }
    const jobId = await startTurn(who, payload.requestId, session, ticket);
    return changed({ sessionId: session.id, jobId });
  });

  define('session.get', async (context, payload) => {
    const { session } = await loadOwnForAccess(context, payload.sessionId);
    return { ok: true, data: view(session) };
  });

  // Answer or skip, then move to the next open question. With none left, the session is complete.
  const respond = (rule) => async (context, payload) => {
    const { who, session: current } = await loadOwnForAccess(context, payload.sessionId);
    requireVersion(current, payload.version);
    const ticket = await ticketSnapshot(context, who); // #177: before the answer or skip is saved
    let next = rule(current, payload);
    // With AI on, no open question means the next one is on its way, not that the session is over.
    if (!next.currentQuestionId && !ai.enabled()) next = finishSession(next);
    const saved = await save(who, current, next);
    const jobId = await answerTurn(who, payload.requestId, saved, ticket);
    return changed({ version: saved.version, jobId });
  };

  define('session.answer', respond((s, p) => answerQuestion(s, { questionId: p.questionId, answer: p.answer })));
  define('session.skip', respond((s, p) => skipQuestion(s, { questionId: p.questionId })));

  // Revisiting only reads the question. Nothing changes until a new answer is sent.
  // On a finished session it is a read-only look, so the results screen can still open a skipped question.
  define('session.revisit', async (context, payload) => {
    const { session: current } = await loadOwnForAccess(context, payload.sessionId);
    requireVersion(current, payload.version);
    let question;
    let previousAnswer;
    if (current.status === SESSION_STATUS.COMPLETE) {
      question = current.questions.find((q) => q.id === payload.questionId);
      if (!question) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
      previousAnswer = question.answer ?? null;
    } else {
      const result = revisitQuestion(current, { questionId: payload.questionId });
      question = result.session.questions.find((q) => q.id === payload.questionId);
      previousAnswer = result.previousAnswer;
    }
    return {
      ok: true,
      data: {
        version: current.version,
        question: { id: question.id, text: question.text, why: question.why },
        previousAnswer,
      },
    };
  });

  define('session.pause', async (context, payload) => {
    const { who, session: current } = await loadOwnForAccess(context, payload.sessionId);
    requireVersion(current, payload.version);
    const next = pauseSession(current);
    const saved = next === current ? current : await save(who, current, next);
    return changed({ status: saved.status, version: saved.version });
  });

  define('session.finish', async (context, payload) => {
    const { who, session: current } = await loadOwnForAccess(context, payload.sessionId);
    requireVersion(current, payload.version);
    const next = finishSession(current);
    const saved = next === current ? current : await save(who, current, next);
    return changed({ status: saved.status, version: saved.version });
  });

  // The caller's draft for one session, or null if there is none yet.
  const findDraft = async (who, sessionId) => {
    try {
      return await drafts.getLatestDraft({ ...who, sessionId });
    } catch (err) {
      if (err?.code === 'NOT_FOUND') return null;
      throw err;
    }
  };

  // Saves the criteria and open decisions from the caller's own session.
  // If the session already has a draft, it is reused instead of saving another version (#168).
 
  
  define('criteria.draft', async (context, payload) => {
    const { who, session } = await loadOwnForAccess(context, payload.sessionId);
    if (ai.enabled()) {
      // v1: results are written only after Finish (rule 6, fourth point). The latest draft job is returned
      // unless it failed; a failed one is retried as a new job with the next attempt number.
      if (session.status !== SESSION_STATUS.COMPLETE) throw Object.assign(new Error(), { code: 'INVALID_INPUT' });
      const draftJobs = await listJobs(who, `draft:${session.id}:`); // newest first
      if (draftJobs[0] && draftJobs[0].state !== 'failed') return changed({ jobId: draftJobs[0].jobId });
      // A draft saved before the AI was on is kept as it is.
      if (await findDraft(who, session.id)) {
        return changed({ jobId: await finishedJob('criteria_draft', who, payload.requestId, session.id) });
      }
      const attempt = Math.max(0, ...draftJobs.map((j) => attemptOf(j.key))) + 1;
      if (attempt > MAX_ATTEMPTS_PER_TURN) return changed({ jobId: draftJobs[0].jobId });
      const ticket = await ticketSnapshot(context, who); // #177
      return changed({ jobId: await queueAi(who, 'criteria_draft', `draft:${session.id}:${attempt}`, session, ticket) });
    }
    if (!(await findDraft(who, session.id))) {
      const { criteria, openDecisions } = buildPlaceholderDraft(session);
      await drafts.saveDraft({
        draftId: newId(),
        siteId: who.siteId,
        ticketKey: who.ticketKey,
        sessionId: session.id,
        ownerAccountId: who.ownerAccountId,
        criteria,
        openDecisions,
      });
    }
    const jobId = await finishedJob('criteria_draft', who, payload.requestId, session.id);
    return changed({ jobId });
  });

  // The caller's own draft for the session on screen: the `sessionId` sent, or else their latest session.
  // People who can only view the ticket have no draft to see.
  
  define('criteria.getDraft', async (context, payload) => {
    const who = caller(context);
    const access = await ticketAccess(context);
    if (access?.canView !== true) {
      throw new AccessError();
    }
    if (access?.canEdit !== true) {
      throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    }

    let session;
    if (typeof payload.sessionId === 'string' && payload.sessionId) {
      session = (await loadOwnForAccessWith(context, payload.sessionId, who, access, access.permission)).session;
    } else {
      const latest = await store.findLatestSession(who);
      if (!latest) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
      await requireSessionAccess(context, latest, who, access.permission);
      session = latest;
    }

    const draft = await findDraft(who, session.id);
    if (!draft) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    return {
      ok: true,
      data: {
        version: draft.version,
        sessionId: draft.sessionId,
        criteria: draft.criteria,
        openDecisions: draft.openDecisions,
      },
    };
  });

  define('job.status', async (context, payload) => {
    const { who, access } = await requireEdit(context);
    if (typeof payload.jobId !== 'string' || !payload.jobId) throw Object.assign(new Error(), { code: 'NOT_FOUND' });

    // The job store returns the parent sessionId from the persisted job input;
    // never trust a sessionId supplied in the resolver payload.
    let job = await jobs.getJob({ jobId: payload.jobId, ...who });
    if (typeof job.sessionId !== 'string' || !job.sessionId) {
      throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    }
    const session = await loadOwn(who, job.sessionId);
    await requireSessionAccess(context, session, who, access.permission);
    // A job still running long after its deadline was lost (for example, the worker stopped).
    // Its outcome is unknown, so it becomes unconfirmed and is not retried automatically (#77).
    if (job.state === 'running' && job.runningSeconds * 1000 > STUCK_AFTER_MS) {
      if (jobs.finishJob) await jobs.finishJob({ jobId: job.jobId, state: 'unconfirmed', errorCode: 'AI_UNCONFIRMED' });
      job = { ...job, state: 'unconfirmed', errorCode: 'AI_UNCONFIRMED' };
    }
    // A job still queued long after it was saved may never have reached the queue. Queue it again:
    // the worker claims each job only once, so this can't run it twice.
    if (job.state === 'queued' && job.ageSeconds * 1000 > REQUEUE_AFTER_MS && requeue) {
      try {
        await requeue(job.jobId);
      } catch (err) {
        console.warn('[job.status] could not queue the job again', err?.name);
      }
    }
    const data = { jobId: job.jobId, state: job.state, result: job.result };
    if (job.state === 'failed' || job.state === 'unconfirmed') data.error = jobError(job.errorCode);
    return { ok: true, data };
  });
}
