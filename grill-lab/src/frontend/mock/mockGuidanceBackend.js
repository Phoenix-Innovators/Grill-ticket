import { MOCK_SOURCES, buildMockGuidance } from './mockGuidance.js';

/**
 * A pretend Context Lab backend that follows docs/backend-interfaces.md, so the screen can be
 * built before the real resolvers exist. It answers guidance.request, guidance.get and the
 * job.status calls for its own jobs, and passes every other operation to `base` (the mock
 * Grill session backend), adding the guidance summary to panel.open.
 *
 * Criteria approval isn't built yet (FE-03), so criteria start out not approved.
 *
 * To see other states, type one or more of these into "Follow up or ask for more detail".
 * Each error happens once, so asking again works:
 *   #approved       criteria count as approved (v1) from now on
 *   #not-approved   criteria count as not approved from now on
 *   #partial        one source is unavailable and one is incomplete
 *   #minimal        only the required parts: no notes, code example or sources
 *   #outdated       the new guidance is marked Outdated
 *   #unknown        the new guidance is marked Freshness unknown
 *   #hidden         the next load can't confirm access, so saved guidance is hidden
 *   #ai-failed      the AI fails; earlier guidance stays
 *   #unconfirmed    the AI times out; the result is unknown
 *   #limit          the usage limit is reached
 *   #lost-check     the first check on the AI job fails like a dropped connection
 * The last three fail only the first time a question is sent, so sending the same text
 * again works, like a real retry.
 *
 * Fields used here that the contract's samples do not show yet:
 *   guidance.get: criteriaVersion, question, createdAt, and title, link, version and excerpt
 *   on each source. panel.open: guidance.exists.
 */

const ERRORS = {
  NOT_FOUND: ["This saved work isn't available.", false],
  ACCESS_DENIED: ["We couldn't confirm your access.", false],
  AI_LIMIT_REACHED: ['The usage limit for AI help has been reached.', false],
  AI_FAILED: ["We couldn't create a response.", true],
  AI_UNCONFIRMED: ["We couldn't confirm the result.", false],
};

const errorFor = (code) => ({ code, message: ERRORS[code][0], retryable: ERRORS[code][1] });
const fail = (code) => ({ ok: false, error: errorFor(code) });

const MARKERS = [
  '#approved', '#not-approved', '#partial', '#minimal', '#outdated', '#unknown', '#hidden',
  '#ai-failed', '#unconfirmed', '#limit', '#lost-check',
];

// The question as the user means it, without any test markers.
const withoutMarkers = (text) =>
  MARKERS.reduce((result, marker) => result.split(marker).join(''), text).replace(/\s+/g, ' ').trim();

const emptyState = () => ({
  approvedVersion: null,
  guidance: null,
  hideNextLoad: false,
  jobs: {},
  results: {},
  // Which error markers have already failed, per question text, so a retry goes through.
  failedOnce: {},
  counter: 1,
});

/**
 * @param {object} options
 * @param {Function} options.base The backend that handles every other operation
 * @param {{load: () => object|null, save: (state: object) => void}} options.storage Where guidance is kept
 * @param {number} options.delayMs How long each call takes
 * @param {number} options.jobMs How long the pretend AI takes
 * @param {() => number} options.now Current time, replaceable in tests
 * @returns {(operation: string, payload?: object) => Promise<object>}
 */
export const createMockGuidanceBackend = ({ base, storage, delayMs = 400, jobMs = 2000, now = Date.now }) => {
  const state = storage.load() || emptyState();
  // Progress saved by an earlier version of this mock has no failedOnce yet.
  if (!state.failedOnce) state.failedOnce = {};

  const nextId = (prefix) => {
    state.counter += 1;
    return `${prefix}-${state.counter}`;
  };

  // Joins the AI's source ids with what the backend knows about each source.
  const describeSources = (ids, partial) =>
    ids.map((id) => {
      const source = { ...MOCK_SOURCES.find((s) => s.id === id) };
      if (partial && id === 'page-1') source.status = 'unavailable';
      if (partial && id === 'code-1') source.status = 'incomplete';
      return source;
    });

  // The real app has a background worker. Here, finished jobs are applied at the next call.
  const finishDueJobs = () => {
    Object.values(state.jobs).forEach((job) => {
      if (job.state !== 'running' || now() < job.readyAt) return;
      job.state = job.outcome;
      if (job.outcome === 'failed') job.error = errorFor('AI_FAILED');
      if (job.outcome === 'unconfirmed') job.error = errorFor('AI_UNCONFIRMED');
      if (job.outcome !== 'succeeded') return;

      const criteriaStatus = state.approvedVersion ? 'approved' : 'not_approved';
      const response = buildMockGuidance({ criteriaStatus, question: job.question, minimal: job.minimal });
      state.guidance = {
        freshness: job.freshness,
        criteriaStatus,
        criteriaVersion: state.approvedVersion,
        question: job.question || null,
        createdAt: new Date(now()).toISOString(),
        response,
        sources: describeSources(response.sources.map((s) => s.id), job.partial),
      };
      job.result = { type: 'guidance' };
    });
  };

  const operations = {
    'guidance.request': (payload) => {
      const text = payload.question || '';
      const has = (marker) => text.includes(marker);
      // True the first time this question asks for this error, then false, so a retry works.
      const failsNow = (marker) => {
        const key = `${marker}:${text}`;
        if (!has(marker) || state.failedOnce[key]) return false;
        state.failedOnce[key] = true;
        return true;
      };
      if (has('#approved')) state.approvedVersion = 1;
      if (has('#not-approved')) state.approvedVersion = null;
      if (failsNow('#limit')) return 'AI_LIMIT_REACHED';
      if (has('#hidden')) state.hideNextLoad = true;

      let outcome = 'succeeded';
      if (failsNow('#ai-failed')) outcome = 'failed';
      else if (failsNow('#unconfirmed')) outcome = 'unconfirmed';
      let freshness = 'current';
      if (has('#outdated')) freshness = 'outdated';
      if (has('#unknown')) freshness = 'unknown';

      const jobId = nextId('guide-job');
      state.jobs[jobId] = {
        state: 'running',
        readyAt: now() + jobMs,
        outcome,
        freshness,
        question: withoutMarkers(text),
        partial: has('#partial'),
        dropFirstCheck: has('#lost-check'),
        minimal: has('#minimal'),
      };
      return { jobId };
    },

    'guidance.get': () => {
      if (state.hideNextLoad) {
        state.hideNextLoad = false;
        return 'ACCESS_DENIED';
      }
      if (!state.guidance) return 'NOT_FOUND';
      return state.guidance;
    },

    'job.status': ({ jobId }) => {
      const job = state.jobs[jobId];
      if (!job) return 'NOT_FOUND';
      if (job.dropFirstCheck) {
        job.dropFirstCheck = false;
        // Like a dropped connection: no answer at all, not an error response.
        throw new Error('Connection dropped');
      }
      return { jobId, state: job.state, result: job.result, error: job.error };
    },
  };

  const isMine = (operation, payload) =>
    operation.startsWith('guidance.') ||
    (operation === 'job.status' && String(payload.jobId).startsWith('guide-job'));

  const handle = (operation, payload) => {
    finishDueJobs();
    if (!operations[operation]) return fail('NOT_FOUND');

    // Repeating a request that worked returns the first result instead of starting twice.
    const { requestId } = payload;
    if (requestId && state.results[requestId]) return state.results[requestId];

    const data = operations[operation](payload);
    if (typeof data === 'string') return fail(data);

    const response = { ok: true, data };
    if (requestId) {
      response.nextRequestId = nextId('guide-req');
      state.results[requestId] = response;
    }
    return response;
  };

  return async (operation, payload = {}) => {
    if (!isMine(operation, payload)) {
      const response = await base(operation, payload);
      // panel.open also says whether saved guidance exists and whether criteria are approved.
      if (operation === 'panel.open' && response.ok) {
        return {
          ...response,
          data: {
            ...response.data,
            approved: state.approvedVersion ? { version: state.approvedVersion } : null,
            guidance: state.guidance ? { exists: true, freshness: state.guidance.freshness } : null,
          },
        };
      }
      return response;
    }

    await new Promise((resolve) => setTimeout(resolve, delayMs));
    let response;
    try {
      response = handle(operation, payload);
    } finally {
      // Saved even when a pretend dropped connection throws, so that failure happens once.
      storage.save(state);
    }
    // Copy the response, as a real network call would, so the screen can't change saved data.
    return JSON.parse(JSON.stringify(response));
  };
};
