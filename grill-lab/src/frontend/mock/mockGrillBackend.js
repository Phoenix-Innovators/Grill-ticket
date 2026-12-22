import { MOCK_QUESTIONS } from './mockQuestions.js';

/**
 * A pretend backend that follows docs/backend-interfaces.md, so the screen can be built
 * before the real resolvers exist. It answers the same operation names with the same
 * { ok, data, nextRequestId } and { ok, error } shapes.
 *
 * To see an error on screen, include one of these in an answer. Each happens once,
 * so sending the same answer again works:
 *   #save-failed   nothing is saved
 *   #conflict      someone else saved a newer version
 *   #ai-failed     the answer is saved, but there is no next question
 *   #unconfirmed   the answer is saved, but the AI result is unknown
 *   #limit         Finish hits the daily AI limit (session stays active)
 *
 * Fields used here that the contract's samples do not show yet:
 *   question.why, answered[].text, and the session status "complete".
 *   session.finish marks the session complete for the v1 Finish button (#136).
 */

const AREAS = ['goal', 'behavior', 'dependencies', 'constraints', 'definition_of_done'];

const ERRORS = {
  INVALID_INPUT: ['Enter an answer.', false],
  NOT_FOUND: ["This saved work isn't available.", false],
  CONFLICT: ['Someone saved a newer version.', false],
  SAVE_FAILED: ["Your change wasn't saved.", true],
  AI_FAILED: ["We couldn't create a response.", true],
  AI_UNCONFIRMED: ["We couldn't confirm the result.", false],
  AI_LIMIT_REACHED: ['The daily AI limit has been reached. Your work is saved. Try again tomorrow.', false],
};

const errorFor = (code) => ({ code, message: ERRORS[code][0], retryable: ERRORS[code][1] });
const fail = (code) => ({ ok: false, error: errorFor(code) });

const emptyState = () => ({ session: null, jobs: {}, results: {}, failedOnce: {}, counter: 1 });

/**
 * @param {object} options
 * @param {{load: () => object|null, save: (state: object) => void}} options.storage Where progress is kept
 * @param {number} options.delayMs How long each call takes
 * @param {number} options.jobMs How long the pretend AI takes
 * @param {() => number} options.now Current time, replaceable in tests
 * @returns {(operation: string, payload?: object) => Promise<object>}
 */
export const createMockGrillBackend = ({ storage, delayMs = 400, jobMs = 1500, now = Date.now }) => {
  const state = storage.load() || emptyState();

  const nextId = (prefix) => {
    state.counter += 1;
    return `${prefix}-${state.counter}`;
  };

  const currentQuestion = () => state.session.questions.find((q) => q.status === 'open') || null;

  // Adds the next question, or marks the session complete when there is nothing left to ask.
  // After Finish, status stays complete — late jobs must not reopen the session (#136 / CodeRabbit).
  const askNextQuestion = () => {
    const { session } = state;
    if (session.status === 'complete') return;
    if (currentQuestion()) return;
    const next = MOCK_QUESTIONS[session.questions.length];
    if (next) {
      session.questions.push({ ...next, status: 'open', answer: null });
      session.status = 'active';
    } else {
      session.status = 'complete';
    }
  };

  // The real app has a background worker. Here, finished jobs are applied at the next call.
  const finishDueJobs = () => {
    Object.values(state.jobs).forEach((job) => {
      if (job.state !== 'running' || now() < job.readyAt) return;
      job.state = job.outcome;
      if (job.outcome === 'failed') job.error = errorFor('AI_FAILED');
      if (job.outcome === 'unconfirmed') job.error = errorFor('AI_UNCONFIRMED');
      if (job.outcome !== 'succeeded') return;
      if (job.type === 'question') {
        askNextQuestion();
        job.result = { type: 'question' };
      } else {
        const question = state.session.questions.find((q) => q.id === job.questionId);
        if (question && question.revisedText) question.text = question.revisedText;
        job.result = { type: 'follow_up', payload: { reply: (question && question.followUpReply) || '' } };
      }
    });
  };

  const startJob = (type, { outcome = 'succeeded', questionId, instant = false } = {}) => {
    const jobId = nextId('job');
    const readyAt = now() + (instant ? 0 : jobMs);
    state.jobs[jobId] = { type, outcome, questionId, readyAt, state: 'running' };
    return jobId;
  };

  const viewSession = () => {
    const { session } = state;
    const question = currentQuestion();
    const withStatus = (status) => session.questions.filter((q) => q.status === status);
    const clearAreas = withStatus('answered').map((q) => q.area);
    return {
      id: session.id,
      status: session.status,
      version: session.version,
      question: question && { id: question.id, text: question.text, why: question.why },
      answered: withStatus('answered').map(({ id, text, answer }) => ({ id, text, answer })),
      skipped: withStatus('skipped').map(({ id, text }) => ({ id, text })),
      clarity: AREAS.map((area) => ({
        area,
        // No sample question covers dependencies, so it starts out clear.
        state: area === 'dependencies' || clearAreas.includes(area) ? 'clear' : 'needs_attention',
      })),
    };
  };

  // Fails the first time a request asks for this error, then lets the retry through.
  const shouldFail = (marker, { answer = '', requestId }) => {
    const key = `${marker}:${requestId}`;
    if (!answer.includes(marker) || state.failedOnce[key]) return false;
    state.failedOnce[key] = true;
    return true;
  };

  const operations = {
    'panel.open': () => ({
      canEdit: true,
      session: state.session && {
        id: state.session.id,
        status: state.session.status,
        version: state.session.version,
      },
    }),

    'session.start': () => {
      // Like the real backend: a finished session is kept, and Start begins a new one.
      if (!state.session || state.session.status === 'complete') {
        state.session = { id: nextId('gs'), status: 'active', version: 1, questions: [] };
      } else {
        if (state.session.status === 'paused') state.session.status = 'active';
        state.session.version += 1;
      }
      const instant = Boolean(currentQuestion());
      return { sessionId: state.session.id, jobId: startJob('question', { instant }) };
    },

    'session.get': () => viewSession(),

    'session.answer': (payload, question) => {
      if (!payload.answer || !payload.answer.trim()) return 'INVALID_INPUT';
      if (shouldFail('#save-failed', payload)) return 'SAVE_FAILED';
      if (shouldFail('#conflict', payload)) {
        state.session.version += 1;
        return 'CONFLICT';
      }
      question.status = 'answered';
      question.answer = payload.answer;
      state.session.version += 1;
      let outcome = 'succeeded';
      if (shouldFail('#ai-failed', payload)) outcome = 'failed';
      if (shouldFail('#unconfirmed', payload)) outcome = 'unconfirmed';
      return { version: state.session.version, jobId: startJob('question', { outcome }) };
    },

    'session.skip': (payload, question) => {
      question.status = 'skipped';
      state.session.version += 1;
      return { version: state.session.version, jobId: startJob('question') };
    },

    // Revisiting only reads the question. Nothing changes until a new answer is sent.
    'session.revisit': (payload, question) => ({
      version: state.session.version,
      question: { id: question.id, text: question.text, why: question.why },
      previousAnswer: question.answer,
    }),

    'session.followUp': (payload, question) => {
      if (!payload.text || !payload.text.trim()) return 'INVALID_INPUT';
      return { jobId: startJob('follow_up', { questionId: question.id }) };
    },

    'session.pause': () => {
      state.session.status = 'paused';
      state.session.version += 1;
      return { status: 'paused', version: state.session.version };
    },

    // v1 Finish: close any open question as skipped, mark complete, keep all answers.
    // Type #limit in any saved answer, then Finish, to try AI_LIMIT_REACHED once.
    'session.finish': (payload) => {
      const answeredText = state.session.questions
        .filter((q) => q.status === 'answered')
        .map((q) => q.answer || '')
        .join('\n');
      if (shouldFail('#limit', { answer: answeredText, requestId: payload.requestId })) {
        return 'AI_LIMIT_REACHED';
      }
      state.session.questions.forEach((q) => {
        if (q.status === 'open') q.status = 'skipped';
      });
      state.session.status = 'complete';
      state.session.version += 1;
      // Drop pending next-question jobs so a late tick cannot reopen the session.
      Object.values(state.jobs).forEach((job) => {
        if (job.state === 'running' && job.type === 'question') {
          job.state = 'succeeded';
          job.result = { type: 'question' };
        }
      });
      return { status: 'complete', version: state.session.version };
    },

    'job.status': ({ jobId }) => {
      const job = state.jobs[jobId];
      if (!job) return 'NOT_FOUND';
      return { jobId, state: job.state, result: job.result, error: job.error };
    },
  };

  const handle = (operation, payload) => {
    if (!operations[operation]) return fail('NOT_FOUND');
    finishDueJobs();

    // Repeating a request that worked returns the first result instead of saving twice.
    const { requestId } = payload;
    if (requestId && state.results[requestId]) return state.results[requestId];

    let question;
    if (operation.startsWith('session.') && operation !== 'session.start') {
      if (!state.session || state.session.id !== payload.sessionId) return fail('NOT_FOUND');
      if ('version' in payload && payload.version !== state.session.version) return fail('CONFLICT');
      if ('questionId' in payload) {
        question = state.session.questions.find((q) => q.id === payload.questionId);
        if (!question) return fail('NOT_FOUND');
      }
    }

    const data = operations[operation](payload, question);
    if (typeof data === 'string') return fail(data);

    const response = { ok: true, data };
    if (requestId || operation === 'panel.open') response.nextRequestId = nextId('req');
    if (requestId) state.results[requestId] = response;
    return response;
  };

  return async (operation, payload = {}) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const response = handle(operation, payload);
    storage.save(state);
    // Copy the response, as a real network call would, so the screen can't change saved data.
    return JSON.parse(JSON.stringify(response));
  };
};

/**
 * Keeps mock progress in this browser so it survives a page reload.
 * If the browser blocks storage, progress lasts only until the panel closes.
 */
export const createBrowserStorage = (key) => ({
  load: () => {
    try {
      return JSON.parse(window.localStorage.getItem(key));
    } catch (error) {
      return null;
    }
  },
  save: (state) => {
    try {
      window.localStorage.setItem(key, JSON.stringify(state));
    } catch (error) {
      // Nothing to do: the mock still works from memory.
    }
  },
});
