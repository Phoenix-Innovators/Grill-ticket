/**
 * BE-03 (#12): Grill Session rules.
 *
 * WHAT THIS FILE IS
 * The "rules" for a Grill Session: what happens when someone answers, skips,
 * revisits, pauses, resumes or finishes. It is deliberately "pure":
 *   - It never talks to Forge SQL, Jira or the AI.
 *   - It never changes the session object you pass in. Every function returns
 *     a NEW session object instead.
 * Keeping the rules pure makes them easy to test with plain `node --test`,
 * and lets the storage layer (PR 2) decide how and when to save changes.
 *
 * FIELD NAMES
 * Field names (id, status, version, questions, text, why, answer) match the
 * frontend mock in src/frontend/mock/mockGrillBackend.js, so the real backend
 * can return exactly what the screen (useGrillSession.js) already expects.
 */

/**
 * The stages a session can be in.
 *   active   - the user can answer, skip and revisit questions.
 *   paused   - work is saved; the user must resume before changing anything.
 *   complete - the user pressed Finish (v1, #136). Nothing can change after this.
 * Object.freeze stops anyone from accidentally changing these values at runtime.
 */
export const SESSION_STATUS = Object.freeze({
  ACTIVE: 'active',
  PAUSED: 'paused',
  COMPLETE: 'complete',
});

/**
 * The states a single question can be in.
 * These match the `state` column in grill_session_questions (VARCHAR(32)).
 * The database does not restrict the values, so this file is the place that does.
 */
export const QUESTION_STATE = Object.freeze({
  UNANSWERED: 'unanswered',
  ANSWERED: 'answered',
  SKIPPED: 'skipped',
});

/**
 * An error type with a `code` the resolver can map to the standard response
 * shape: { ok: false, error: { code, message, retryable } }.
 * Codes used here:
 *   INVALID_INPUT - the request itself is wrong (e.g. empty answer).
 *   NOT_FOUND     - the question is not part of this session.
 *   CONFLICT      - the session is in the wrong stage for this action.
 * None of these get better by retrying the same request, so retryable is false.
 * Messages must never include the user's private answer text.
 */
export class SessionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
    this.retryable = false;
  }
}

/**
 * Finds a question in this session by its id.
 * Throws NOT_FOUND if it is not there, which also stops someone from
 * answering a question that belongs to a different session.
 */
function findQuestion(session, id) {
  const question = session.questions.find((q) => q.id === id);
  if (!question) {
    throw new SessionError('NOT_FOUND', 'Question not found in this session.');
  }
  return question;
}

/** Throws CONFLICT if the session has been finished. */
function requireNotComplete(session) {
  if (session.status === SESSION_STATUS.COMPLETE) {
    throw new SessionError('CONFLICT', 'Session is finished.');
  }
}

/** Throws CONFLICT unless the session is active (not paused, not finished). */
function requireActive(session) {
  requireNotComplete(session);
  if (session.status !== SESSION_STATUS.ACTIVE) {
    throw new SessionError('CONFLICT', 'Session is paused. Resume it first.');
  }
}

/**
 * Returns a NEW questions array where only the matching question is changed.
 * The spread syntax ({ ...q, ...changes }) copies the old question and then
 * overwrites only the fields in `changes`.
 */
function updateQuestion(session, id, changes) {
  return session.questions.map((q) => (q.id === id ? { ...q, ...changes } : q));
}

/**
 * Picks the next unanswered question to show.
 * It looks for the first unanswered question AFTER the one just handled
 * (by ordinal, i.e. the order questions were asked). If there is none after it,
 * it wraps around to the earliest unanswered one.
 * Returns null when nothing is left. In that case the screen waits for the
 * AI job (PR 3) to generate the next question.
 */
function nextOpenQuestionId(questions, afterOrdinal) {
  const open = questions
    .filter((q) => q.state === QUESTION_STATE.UNANSWERED)
    .sort((a, b) => a.ordinal - b.ordinal);
  const next = open.find((q) => q.ordinal > afterOrdinal) ?? open[0];
  return next ? next.id : null;
}

/**
 * Saves an answer to a question and moves to the next open question.
 * Rules:
 *   - The session must be active.
 *   - The question must belong to this session.
 *   - The answer cannot be empty or only spaces.
 *   - The answer is saved EXACTLY as typed (no trimming), matching the mock
 *     test "keeps answers exactly as typed".
 * Answering a previously skipped question resolves it (it stops counting as skipped).
 */
export function answerQuestion(session, { questionId, answer }) {
  requireActive(session);
  const question = findQuestion(session, questionId);

  // trim() is only used for the check; the original text is what gets saved.
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new SessionError('INVALID_INPUT', 'Answer cannot be empty.');
  }

  const questions = updateQuestion(session, questionId, {
    state: QUESTION_STATE.ANSWERED,
    answer,
  });
  return {
    ...session,
    questions,
    currentQuestionId: nextOpenQuestionId(questions, question.ordinal),
  };
}

/**
 * Skips a question. A skip is NOT an answer: it does not count toward
 * "answered", and the question can be revisited later. If the session is
 * finished with skipped questions, they become open questions on the
 * results screen.
 */
export function skipQuestion(session, { questionId }) {
  requireActive(session);
  const question = findQuestion(session, questionId);
  if (question.state === QUESTION_STATE.ANSWERED) {
    throw new SessionError('INVALID_INPUT', 'An answered question cannot be skipped.');
  }

  const questions = updateQuestion(session, questionId, { state: QUESTION_STATE.SKIPPED });
  return {
    ...session,
    questions,
    currentQuestionId: nextOpenQuestionId(questions, question.ordinal),
  };
}

/**
 * Goes back to an earlier question in this session.
 * Returns both the updated session and the previous answer (or null), so the
 * screen can pre-fill the answer box. Note: the v1 screen only offers
 * revisiting SKIPPED questions (#136), but the rule itself allows any question.
 */
export function revisitQuestion(session, { questionId }) {
  requireActive(session);
  const question = findQuestion(session, questionId);
  return {
    session: { ...session, currentQuestionId: questionId },
    previousAnswer: question.answer ?? null,
  };
}

/**
 * Pauses the session. Pausing an already paused session is not an error:
 * it returns the SAME object. The storage layer can check `next === session`
 * and skip saving (and skip bumping the version number).
 */
export function pauseSession(session) {
  requireNotComplete(session);
  if (session.status === SESSION_STATUS.PAUSED) return session;
  return { ...session, status: SESSION_STATUS.PAUSED };
}

/** Resumes a paused session. Resuming an active session returns the same object. */
export function resumeSession(session) {
  requireNotComplete(session);
  if (session.status === SESSION_STATUS.ACTIVE) return session;
  return { ...session, status: SESSION_STATUS.ACTIVE };
}

/**
 * Finishes the session (v1 Finish button, #136).
 *   - Any question still unanswered (normally the one on screen) becomes
 *     skipped, matching the mock: "Finish completes early and turns the open
 *     question into skipped". Skipped questions become open questions on the
 *     results screen.
 *   - There is no current question after finishing.
 *   - It does not wait for a pending next-question AI job.
 *   - Finishing twice returns the same object.
 */
export function finishSession(session) {
  if (session.status === SESSION_STATUS.COMPLETE) return session;
  const questions = session.questions.map((q) =>
    q.state === QUESTION_STATE.UNANSWERED ? { ...q, state: QUESTION_STATE.SKIPPED } : q,
  );
  return { ...session, status: SESSION_STATUS.COMPLETE, questions, currentQuestionId: null };
}

/**
 * Progress as COUNTS only, e.g. "2 answered · 1 skipped".
 * There is no question limit, so a percentage or "3 of 5" would be misleading.
 */
export function getProgress(session) {
  const count = (state) => session.questions.filter((q) => q.state === state).length;
  const answered = count(QUESTION_STATE.ANSWERED);
  const skipped = count(QUESTION_STATE.SKIPPED);
  const unanswered = count(QUESTION_STATE.UNANSWERED);
  return {
    answered,
    skipped,
    unanswered,
    label: `${answered} answered · ${skipped} skipped · ${unanswered} open`,
  };
}

/**
 * Converts the internal session into the shape the screen expects
 * (see useGrillSession.js and mockGrillBackend.js).
 * Only the fields the screen needs are returned, so internal fields
 * (like ordinal) never leak into the UI.
 */
export function toView(session) {
  const current = session.questions.find((q) => q.id === session.currentQuestionId);
  const withState = (state) => session.questions.filter((q) => q.state === state);
  return {
    id: session.id,
    status: session.status,
    version: session.version,
    question: current ? { id: current.id, text: current.text, why: current.why } : null,
    answered: withState(QUESTION_STATE.ANSWERED).map(({ id, text, answer }) => ({ id, text, answer })),
    skipped: withState(QUESTION_STATE.SKIPPED).map(({ id, text }) => ({ id, text })),
  };
}
