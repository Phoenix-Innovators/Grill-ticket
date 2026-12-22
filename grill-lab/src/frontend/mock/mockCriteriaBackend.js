import { MOCK_ASSUMPTIONS, MOCK_CRITERIA, MOCK_OPEN_DECISIONS } from './mockCriteria.js';

/**
 * A pretend criteria backend for v1, following docs/backend-interfaces.md (Criteria), so the
 * results screen can be built before the real AI prompt (#27) and saving (#13) exist.
 *
 * v1 only drafts and reads results: criteria.draft, criteria.getDraft, and job.status for its
 * own jobs. Editing and approving (saveDraft, approve, history) are v2. Every other operation
 * goes to `base` (the mock Grill session backend), and panel.open also says whether results exist.
 *
 * To make drafting fail once, include #draft-failed in a Grill session answer.
 *
 * Fields used here that the contract's samples do not show yet:
 *   criteria.getDraft: assumptions. panel.open: criteria.hasResults.
 */

const ERRORS = {
    NOT_FOUND: ["This saved work isn't available.", false],
    AI_FAILED: ["We couldn't write the results.", true],
};

const errorFor = (code) => ({ code, message: ERRORS[code][0], retryable: ERRORS[code][1] });
const fail = (code) => ({ ok: false, error: errorFor(code) });

const emptyState = () => ({ draft: null, jobs: {}, results: {}, failedOnce: {}, counter: 1 });

const copy = (value) => JSON.parse(JSON.stringify(value));

/**
 * @param {object} options
 * @param {Function} options.base The backend that handles every other operation
 * @param {{load: () => object|null, save: (state: object) => void}} options.storage Where results are kept
 * @param {number} options.delayMs How long each call takes
 * @param {number} options.jobMs How long the pretend AI takes
 * @param {() => number} options.now Current time, replaceable in tests
 * @returns {(operation: string, payload?: object) => Promise<object>}
 */
export const createMockCriteriaBackend = ({ base, storage, delayMs = 400, jobMs = 1500, now = Date.now }) => {
    const state = storage.load() || emptyState();

    const nextId = (prefix) => {
        state.counter += 1;
        return `${prefix}-${state.counter}`;
    };

    // Fails the first time for this session, then lets the retry through.
    const shouldFail = (marker, texts, key) => {
        const failKey = `${marker}:${key}`;
        if (!texts.some((text) => String(text).includes(marker)) || state.failedOnce[failKey]) return false;
        state.failedOnce[failKey] = true;
        return true;
    };

    // The results come from the Grill session: skipped questions become open questions, never criteria.
    const buildResults = async (sessionId) => {
        const response = await base('session.get', { sessionId });
        const session = response.ok ? response.data : { skipped: [] };
        const skipped = session.skipped.map((q) => ({ id: `skip-${q.id}`, text: q.text, skipped: true }));
        return {
            version: state.draft ? state.draft.version + 1 : 1,
            sessionId,
            criteria: copy(MOCK_CRITERIA),
            openDecisions: [...skipped, ...copy(MOCK_OPEN_DECISIONS)],
            assumptions: copy(MOCK_ASSUMPTIONS),
        };
    };

    // The real app has a background worker. Here, a finished job is applied when it is checked.
    const finishJob = async (job) => {
        if (job.state !== 'running' || now() < job.readyAt) return;
        if (job.outcome === 'failed') {
            job.state = 'failed';
            job.error = errorFor('AI_FAILED');
            return;
        }
        state.draft = await buildResults(job.sessionId);
        job.state = 'succeeded';
        job.result = { type: 'criteria_draft', version: state.draft.version };
    };

    const operations = {
        'criteria.draft': async ({ sessionId }) => {
            if (!sessionId) return 'NOT_FOUND';
            const session = await base('session.get', { sessionId });
            if (!session.ok) return 'NOT_FOUND';
            const answers = session.data.answered.map((q) => q.answer);
            const outcome = shouldFail('#draft-failed', answers, sessionId) ? 'failed' : 'succeeded';
            const jobId = nextId('crit-job');
            state.jobs[jobId] = { sessionId, outcome, state: 'running', readyAt: now() + jobMs };
            return { jobId };
        },

        // Saved results are returned as they are; they are never regenerated on reload.
        // Like the real backend, a draft belongs to one session (the latest one when no id is sent),
        // so a new session has none yet.
        'criteria.getDraft': async ({ sessionId } = {}) => {
            const panel = sessionId ? null : await base('panel.open');
            const forSession = sessionId || (panel && panel.ok && panel.data.session ? panel.data.session.id : null);
            return state.draft && state.draft.sessionId === forSession ? copy(state.draft) : 'NOT_FOUND';
        },

        'job.status': async ({ jobId }) => {
            const job = state.jobs[jobId];
            if (!job) return 'NOT_FOUND';
            await finishJob(job);
            return { jobId, state: job.state, result: job.result, error: job.error };
        },
    };

    const isMine = (operation, payload) =>
        operation.startsWith('criteria.') ||
        (operation === 'job.status' && String(payload.jobId).startsWith('crit-job'));

    const handle = async (operation, payload) => {
        if (!operations[operation]) return fail('NOT_FOUND');

        // Repeating a request that worked returns the first result instead of starting another job.
        const { requestId } = payload;
        if (requestId && state.results[requestId]) return state.results[requestId];

        const data = await operations[operation](payload);
        if (typeof data === 'string') return fail(data);

        const response = { ok: true, data };
        if (requestId) {
            response.nextRequestId = nextId('crit-req');
            state.results[requestId] = response;
        }
        return response;
    };

    return async (operation, payload = {}) => {
        if (!isMine(operation, payload)) {
            const response = await base(operation, payload);
            if (operation === 'panel.open' && response.ok) {
                return { ...response, data: { ...response.data, criteria: { hasResults: Boolean(state.draft) } } };
            }
            return response;
        }

        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const response = await handle(operation, payload);
        storage.save(state);
        // Copy the response, as a real network call would, so the screen can't change saved data.
        return copy(response);
    };
};