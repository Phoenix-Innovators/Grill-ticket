// #169: the real work behind the two AI job types, for the queue consumer (BE-07, jobRunner.js).
//   question        asks the model for the next question and adds it to the session
//   criteria_draft  asks the model for the acceptance criteria and saves them as the session's draft
//
// A handler is { isReady, isStillWanted, call, save } (jobRunner.js). The job holds the session id and version.
// The request is rebuilt here from the owner's saved session and a ticket:
// - AI_REAL_TICKETS off (default): the fixed demo ticket.
// - AI_REAL_TICKETS on (#177): the open ticket's title and description, read as the user and filtered by the
//   resolver, saved on the job. If it is missing, nothing is sent: the demo ticket is never used instead.
//
// Job rules (docs/backend-interfaces.md, Background jobs, rules 5 and 6):
// - A turn's result is applied only if the session is still active, has no question on screen, and no
//   newer turn has started. Otherwise it is dropped. The save is version-checked, so a Finish or Pause
//   that lands while the AI is answering wins, and the late result is dropped.
// - A finished job never changes the session's status. `offer_draft` adds no question.
// - A draft is saved once per session, and skipped questions are always kept as open decisions.

import crypto from 'node:crypto';
import { fetch as forgeFetch } from '@forge/api';
import * as sessionStore from '../db/sessionStore.js';
import * as draftStore from '../db/draftStore.js';
import * as jobStore from '../db/jobStore.js';
import { callModel as realCallModel } from './callModel.mjs';
import { buildRequest } from './buildRequest.mjs';
import { DEMO_TICKET } from './demoTicket.mjs';
import { CLARIFICATION_PROMPT, CRITERIA_PROMPT } from './prompts.mjs';
import { aiConfig } from './aiConfig.js';

// One request waits at most 50 s. callModel makes up to 2 tries per provider and may fall back to a second
// provider, so the job's deadline (limits.js) is passed in too: no request starts after it.
export const PER_TRY_MS = 50 * 1000;
// Time kept before the deadline to save the result.
export const SAVE_MARGIN_MS = 15 * 1000;

const realDeps = () => ({
  store: sessionStore,
  drafts: draftStore,
  jobs: jobStore,
  newId: () => crypto.randomUUID(),
  callModel: realCallModel,
  fetchFn: forgeFetch,
  env: process.env,
  log: console,
});

const isConflict = (err) => err?.code === 'CONFLICT';

export function createAiHandlers(overrides = {}) {
  const { store, drafts, jobs, newId, callModel, fetchFn, env, log } = { ...realDeps(), ...overrides };

  // Every read and write is scoped to the job's own site, ticket and owner (SEC-04).
  const owner = (job) => ({ siteId: job.siteId, ticketKey: job.ticketKey, ownerAccountId: job.ownerAccountId });
  const load = (job) => store.getSessionById({ sessionId: job.input?.sessionId, ...owner(job) });
  const isNewest = async (job, prefix) => {
    const list = await jobs.listJobsByKeyPrefix({ ...owner(job), prefix });
    return list[0]?.jobId === job.jobId;
  };
  const findDraft = async (job, sessionId) => {
    try {
      return await drafts.getLatestDraft({ ...owner(job), sessionId });
    } catch (err) {
      if (err?.code === 'NOT_FOUND') return null;
      throw err;
    }
  };

  const hasText = (value) => typeof value === 'string' && value.trim() !== '';
  // A missing OpenRouter key is caught before the call is counted, so it doesn't use up the daily limit.
  const isReady = () => hasText(env.OPENROUTER_API_KEY);
  // #172: callModel falls back to Cloudflare Workers AI when OpenRouter is over its limit (429), if both
  // Cloudflare settings are present. Without them, OpenRouter is the only provider.
  const cloudflare = () => (hasText(env.CLOUDFLARE_ACCOUNT_ID) && hasText(env.CLOUDFLARE_API_TOKEN)
    ? { accountId: env.CLOUDFLARE_ACCOUNT_ID.trim(), apiToken: env.CLOUDFLARE_API_TOKEN }
    : undefined);
  // Logs each AI request's host and HTTP status (for example "openrouter.ai 429", "api.cloudflare.com 200"),
  // so the logs show which provider answered. Never the URL path, the request or the reply.
  const loggedFetch = async (url, options) => {
    const res = await fetchFn(url, options);
    let host = 'unknown';
    try { host = new URL(url).hostname; } catch { /* keep 'unknown' */ }
    log.info?.('[ai provider]', host, res?.status);
    return res;
  };

  // `wanted` is checked again on the session that would be sent: a Pause or Finish after the runner's
  // check stops the send, and nothing reaches the AI.
  // #177: the ticket to send, or null when real tickets are on and the job has no usable ticket.
  const hasTicketText = (t) => Boolean(t) && hasText(t.title) && typeof t.description === 'string';
  const ticketFor = (job) => {
    if (!aiConfig(env).realTickets) return DEMO_TICKET;
    const ticket = job.input?.ticket;
    return hasTicketText(ticket) ? { title: ticket.title, description: ticket.description } : null;
  };

  const ask = async (job, requestedType, instructions, wanted, { deadlineAt } = {}) => {
    const session = await load(job);
    if (!(await wanted(job, session))) return { ok: false, notSent: true, dropped: true };
    const ticket = ticketFor(job);
    if (!ticket) return { ok: false, code: 'AI_FAILED', notSent: true };
    const request = buildRequest({ requestedType, ticket, session });
    const res = await callModel({
      instructions,
      request,
      apiKey: env.OPENROUTER_API_KEY,
      cloudflare: cloudflare(),
      fetchFn: loggedFetch,
      timeoutMs: PER_TRY_MS,
      ...(Number.isFinite(deadlineAt) ? { deadlineAt: deadlineAt - SAVE_MARGIN_MS } : {}),
    });
    if (res.ok) return { ok: true, result: res.reply };
    return res.notSent ? { ok: false, code: res.code, notSent: true } : { ok: false, code: res.code };
  };

  // A currentQuestionId that points at no stored question (a save cut off half way: Forge SQL has no
  // transactions) counts as no question, so the turn still adds one.
  const hasOpenQuestion = (session) =>
    Boolean(session.currentQuestionId) && session.questions.some((q) => q.id === session.currentQuestionId);
  const turnWanted = async (job, session) => session.status === 'active' && !hasOpenQuestion(session)
    && isNewest(job, `turn:${session.id}:`);

  const question = {
    isReady,
    isStillWanted: async (job) => turnWanted(job, await load(job)),
    call: (job, options) => ask(job, 'question', CLARIFICATION_PROMPT, turnWanted, options),
    async save(job, reply) {
      const session = await load(job);
      if (!(await turnWanted(job, session))) return { dropped: true };
      const { action, question: text, why, clarity } = reply.payload;
      const update = {
        sessionId: session.id,
        ...owner(job),
        ticketKey: job.ticketKey,
        expectedVersion: session.version,
        status: session.status,
        clarity,
      };
      try {
        if (action === 'ask' && typeof text === 'string' && text.trim()) {
          const ordinal = session.questions.reduce((max, q) => Math.max(max, q.ordinal), -1) + 1;
          const added = { id: newId(), ordinal, text, why: why || '', state: 'unanswered', answer: null };
          // Only the new question is written. Rewriting the older ones from this snapshot could undo an
          // answer saved after the session was loaded (the store adds or updates each row by its id).
          await store.updateSessionWithVersion({ ...update, currentQuestionId: added.id, questions: [added] });
          return {};
        }
        // offer_draft: no new question. The session stays active until the user clicks Finish.
        // The marker lets session.start return this turn instead of asking the AI again.
        await store.updateSessionWithVersion({ ...update, currentQuestionId: null, questions: undefined });
        return { offerDraft: true };
      } catch (err) {
        if (!isConflict(err)) throw err;
        return { dropped: true }; // the session changed while the AI answered: the result is dropped
      }
    },
  };

  const draftWanted = async (job, session) => session.status === 'complete'
    && !(await findDraft(job, session.id)) && isNewest(job, `draft:${session.id}:`);

  const criteria_draft = {
    isReady,
    isStillWanted: async (job) => draftWanted(job, await load(job)),
    call: (job, options) => ask(job, 'criteria_draft', CRITERIA_PROMPT, draftWanted, options),
    async save(job, reply) {
      const session = await load(job);
      if (!(await draftWanted(job, session))) return { dropped: true };
      const { criteria = [], openDecisions = [] } = reply.payload;
      // The session's own skips are the only "skipped" entries. The model's rewording of a skip is dropped,
      // so a skipped question is never listed twice or turned into a rule.
      const skippedTexts = new Set(session.questions.filter((q) => q.state === 'skipped').map((q) => q.text.trim()));
      const fromModel = openDecisions
        .filter(({ text }) => !/\(question skipped\)\.?\s*$/i.test(text) && !skippedTexts.has(text.trim()))
        .map(({ id, text }) => ({ id, text }));
      const skipped = session.questions
        .filter((q) => q.state === 'skipped')
        .map((q) => ({ id: `skip-${q.id}`, text: q.text, skipped: true }));
      await drafts.saveDraft({
        draftId: newId(),
        siteId: job.siteId,
        ticketKey: job.ticketKey,
        sessionId: session.id,
        ownerAccountId: job.ownerAccountId,
        criteria: criteria.map(({ id, text, sourceIds }) => ({ id, text, sourceIds: sourceIds || [] })),
        openDecisions: [...skipped, ...fromModel],
      });
      return {};
    },
  };

  return { question, criteria_draft };
}
