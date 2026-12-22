import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockGrillBackend } from '../src/frontend/mock/mockGrillBackend.js';
import { createMockCriteriaBackend } from '../src/frontend/mock/mockCriteriaBackend.js';
import { MOCK_CRITERIA } from '../src/frontend/mock/mockCriteria.js';

// Keeps saved progress as text, the way a browser does.
const createStorage = () => {
    let saved = null;
    return {
        load: () => JSON.parse(saved),
        save: (state) => {
            saved = JSON.stringify(state);
        },
    };
};

const createBackends = () => {
    const grillStorage = createStorage();
    const criteriaStorage = createStorage();
    const build = () => {
        const grill = createMockGrillBackend({ storage: grillStorage, delayMs: 0, jobMs: 0 });
        return createMockCriteriaBackend({ base: grill, storage: criteriaStorage, delayMs: 0, jobMs: 0 });
    };
    return { call: build(), reopen: build };
};

// Starts a Grill session, answers the first question and skips the second.
const startSession = async (call, { answer = 'Product managers' } = {}) => {
    const opened = await call('panel.open');
    const started = await call('session.start', { requestId: opened.nextRequestId });
    const { sessionId, jobId } = started.data;
    await call('job.status', { jobId });
    let session = (await call('session.get', { sessionId })).data;
    const answered = await call('session.answer', {
        sessionId, questionId: session.question.id, answer, version: session.version, requestId: started.nextRequestId,
    });
    await call('job.status', { jobId: answered.data.jobId });
    session = (await call('session.get', { sessionId })).data;
    const skipped = await call('session.skip', {
        sessionId, questionId: session.question.id, version: session.version, requestId: answered.nextRequestId,
    });
    await call('job.status', { jobId: skipped.data.jobId });
    return { sessionId, requestId: skipped.nextRequestId, skippedText: session.question.text };
};

const writeResults = async (call, sessionId, requestId) => {
    const drafted = await call('criteria.draft', { sessionId, requestId });
    const job = (await call('job.status', { jobId: drafted.data.jobId })).data;
    return { job, nextRequestId: drafted.nextRequestId, results: (await call('criteria.getDraft')).data };
};

test('no results until they are requested', async () => {
    const { call } = createBackends();
    const opened = await call('panel.open');
    assert.deepEqual(opened.data.criteria, { hasResults: false });
    assert.equal((await call('criteria.getDraft')).error.code, 'NOT_FOUND');
});

test('results have criteria, and skipped questions become open questions, never criteria', async () => {
    const { call } = createBackends();
    const { sessionId, requestId, skippedText } = await startSession(call);
    const { job, results } = await writeResults(call, sessionId, requestId);

    assert.equal(job.state, 'succeeded');
    assert.deepEqual(results.criteria.map((c) => c.text), MOCK_CRITERIA.map((c) => c.text));
    assert.ok(results.openDecisions.some((d) => d.text === skippedText && d.skipped));
    assert.ok(!results.criteria.some((c) => c.text.includes(skippedText)));
    assert.equal((await call('panel.open')).data.criteria.hasResults, true);
});

test('results are saved and come back unchanged when the panel opens again', async () => {
    const { call, reopen } = createBackends();
    const { sessionId, requestId } = await startSession(call);
    const { results } = await writeResults(call, sessionId, requestId);

    const later = reopen();
    assert.equal((await later('panel.open')).data.criteria.hasResults, true);
    assert.deepEqual((await later('criteria.getDraft')).data, results);
});

test('repeating a request returns the first job instead of starting another', async () => {
    const { call } = createBackends();
    const { sessionId, requestId } = await startSession(call);
    const first = await call('criteria.draft', { sessionId, requestId });
    const again = await call('criteria.draft', { sessionId, requestId });
    assert.deepEqual(again, first);
});

test('a failed AI call can be tried again', async () => {
    const { call } = createBackends();
    const { sessionId, requestId } = await startSession(call, { answer: 'Editors #draft-failed' });
    const failed = await call('criteria.draft', { sessionId, requestId });
    const job = (await call('job.status', { jobId: failed.data.jobId })).data;
    assert.equal(job.state, 'failed');
    assert.equal(job.error.code, 'AI_FAILED');
    assert.equal(job.error.retryable, true);

    const retried = await writeResults(call, sessionId, failed.nextRequestId);
    assert.equal(retried.job.state, 'succeeded');
});

test('drafting needs a real Grill session', async () => {
    const { call } = createBackends();
    assert.equal((await call('criteria.draft', { sessionId: 'nope', requestId: 'r1' })).error.code, 'NOT_FOUND');
    assert.equal((await call('criteria.draft', {})).error.code, 'NOT_FOUND');
});
// "Start a new session" on a finished session: the mocks behave like the real backend.
test('after Finish, Start begins a new session, and the old results stay with the old session', async () => {
    const { call } = createBackends();
    const { sessionId, requestId } = await startSession(call);
    const before = (await call('session.get', { sessionId })).data;
    const finished = await call('session.finish', { sessionId, version: before.version, requestId });
    assert.equal(finished.ok, true);
    const { results: oldResults, nextRequestId } = await writeResults(call, sessionId, finished.nextRequestId);
    assert.equal(oldResults.sessionId, sessionId);

    const started = await call('session.start', { requestId: nextRequestId });
    assert.equal(started.ok, true);
    assert.notEqual(started.data.sessionId, sessionId, 'a new session, not the finished one');
    const fresh = (await call('session.get', { sessionId: started.data.sessionId })).data;
    assert.equal(fresh.status, 'active');
    assert.equal(fresh.answered.length + fresh.skipped.length, 0);

    assert.equal((await call('criteria.getDraft')).error.code, 'NOT_FOUND', 'the new session has no results yet');
    assert.equal((await call('criteria.getDraft', { sessionId })).data.sessionId, sessionId, 'the old results are kept');
});
