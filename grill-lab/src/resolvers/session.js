import crypto from 'node:crypto';
import {
  createSession,
  findActiveOrPausedSession,
  getSessionById,
  StoreError,
  updateSessionWithVersion,
} from '../db/sessionStore.js';
import { withRequestReceipt } from '../db/requestReceipts.js';
import {
  answerQuestion,
  finishSession,
  pauseSession,
  revisitQuestion,
  SESSION_STATUS,
  SessionError,
  skipQuestion,
  toView,
} from '../grill/session.js';

function getCaller(context) {
  return {
    siteId: context?.cloudId || 'default-site',
    ownerAccountId: context?.accountId,
    ticketKey: context?.extension?.issue?.key,
  };
}

function wrapError(err) {
  if (err instanceof StoreError || err instanceof SessionError) {
    return { ok: false, error: { code: err.code || 'INVALID_INPUT', message: err.message } };
  }
  return { ok: false, error: { code: 'INTERNAL_ERROR', message: err.message || 'Unexpected error' } };
}

async function assertEditAccess(context, readJiraIssueSource, ticketKey) {
  if (!context?.accountId) {
    throw new StoreError('UNAUTHORIZED', 'Missing caller accountId');
  }
  if (typeof readJiraIssueSource === 'function' && ticketKey) {
    const issue = await readJiraIssueSource(ticketKey);
    if (issue?.permissions?.EDIT_ISSUES === false) {
      throw new StoreError('FORBIDDEN', 'Edit access required');
    }
  }
}

export function registerSessionResolvers(resolver, { readJiraIssueSource } = {}) {
  resolver.define('panel.open', async ({ context }) => {
    try {
      const { siteId, ownerAccountId, ticketKey } = getCaller(context);
      await assertEditAccess(context, readJiraIssueSource, ticketKey);
      const session = await findActiveOrPausedSession({ siteId, ticketKey, ownerAccountId });
      return {
        ok: true,
        data: { session: session ? toView(session) : null },
        nextRequestId: crypto.randomUUID(),
      };
    } catch (err) {
      return wrapError(err);
    }
  });

  resolver.define('session.start', async ({ context, payload = {} }) => {
    try {
      const { siteId, ownerAccountId } = getCaller(context);
      const ticketKey = payload.ticketKey || context?.extension?.issue?.key;
      await assertEditAccess(context, readJiraIssueSource, ticketKey);

      return await withRequestReceipt(
        {
          requestId: payload.requestId,
          siteId,
          ticketKey,
          ownerAccountId,
          operation: 'session.start',
          payload,
        },
        async () => {
          const existing = await findActiveOrPausedSession({ siteId, ticketKey, ownerAccountId });
          if (existing) {
            return {
              ok: true,
              data: { session: toView(existing), resumed: true },
              nextRequestId: crypto.randomUUID(),
            };
          }

          const created = await createSession({
            sessionId: crypto.randomUUID(),
            siteId,
            ticketKey,
            ownerAccountId,
            status: SESSION_STATUS.ACTIVE,
            version: 1,
            clarity: payload.clarity || {},
            questions: payload.questions || [],
          });

          return {
            ok: true,
            data: { session: toView(created), resumed: false },
            nextRequestId: crypto.randomUUID(),
          };
        }
      );
    } catch (err) {
      return wrapError(err);
    }
  });

  resolver.define('session.get', async ({ context, payload = {} }) => {
    try {
      const { siteId, ownerAccountId, ticketKey } = getCaller(context);
      await assertEditAccess(context, readJiraIssueSource, ticketKey);
      const session = await getSessionById({
        sessionId: payload.sessionId,
        siteId,
        ownerAccountId,
      });
      return {
        ok: true,
        data: { session: toView(session) },
        nextRequestId: crypto.randomUUID(),
      };
    } catch (err) {
      return wrapError(err);
    }
  });

  const handleMutation = (operation, mutator) => async ({ context, payload = {} }) => {
    try {
      const { siteId, ownerAccountId, ticketKey } = getCaller(context);
      await assertEditAccess(context, readJiraIssueSource, ticketKey);

      return await withRequestReceipt(
        {
          requestId: payload.requestId,
          siteId,
          ticketKey,
          ownerAccountId,
          operation,
          payload,
        },
        async () => {
          const current = await getSessionById({
            sessionId: payload.sessionId,
            siteId,
            ownerAccountId,
          });
          const next = mutator(current, payload);
          const saved = await updateSessionWithVersion({
            sessionId: current.sessionId,
            siteId,
            ownerAccountId,
            expectedVersion: payload.version,
            status: next.status,
            currentQuestionId: next.currentQuestionId,
            clarity: next.clarity,
            questions: next.questions,
          });
          return {
            ok: true,
            data: { session: toView(saved) },
            nextRequestId: crypto.randomUUID(),
          };
        }
      );
    } catch (err) {
      return wrapError(err);
    }
  };

  resolver.define(
    'session.answer',
    handleMutation('session.answer', (current, payload) =>
      answerQuestion(current, { questionId: payload.questionId, answer: payload.answer })
    )
  );

  resolver.define(
    'session.skip',
    handleMutation('session.skip', (current, payload) =>
      skipQuestion(current, { questionId: payload.questionId })
    )
  );

  resolver.define(
    'session.revisit',
    handleMutation('session.revisit', (current, payload) =>
      revisitQuestion(current, { questionId: payload.questionId })
    )
  );

  resolver.define(
    'session.pause',
    handleMutation('session.pause', (current, payload) =>
      payload.end ? finishSession(current) : pauseSession(current)
    )
  );
}
