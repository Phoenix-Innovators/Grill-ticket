// v1 results screen: AI-suggested criteria and open questions, read-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { useCriteriaResults } from '../src/frontend/criteria-results/useCriteriaResults.js';
import { createMockGrillBackend } from '../src/frontend/mock/mockGrillBackend.js';
import { createMockCriteriaBackend } from '../src/frontend/mock/mockCriteriaBackend.js';

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const createStorage = () => {
    let saved = null;
    return { load: () => JSON.parse(saved), save: (state) => { saved = JSON.stringify(state); } };
};

// Runs a hook inside a tiny component and returns a function that reads its latest result.
const renderHook = async (useHook) => {
    let latest;
    const Probe = () => {
        latest = useHook();
        return null;
    };
    await act(async () => {
        TestRenderer.create(React.createElement(Probe));
    });
    return () => latest;
};

// Mock backends with no delays. The same storage is kept so the panel can be "opened again".
const createWorld = () => {
    const grillStorage = createStorage();
    const criteriaStorage = createStorage();
    return () => {
        const grill = createMockGrillBackend({ storage: grillStorage, delayMs: 0, jobMs: 0 });
        return createMockCriteriaBackend({ base: grill, storage: criteriaStorage, delayMs: 0, jobMs: 0 });
    };
};

// Starts a Grill session and skips the first question.
const startAndSkip = async (backend, { answer } = {}) => {
    const opened = await backend('panel.open');
    const started = await backend('session.start', { requestId: opened.nextRequestId });
    const { sessionId, jobId } = started.data;
    await backend('job.status', { jobId });
    const session = (await backend('session.get', { sessionId })).data;
    if (answer) {
        const answered = await backend('session.answer', {
            sessionId, questionId: session.question.id, answer, version: session.version, requestId: started.nextRequestId,
        });
        await backend('job.status', { jobId: answered.data.jobId });
        return { sessionId };
    }
    const skipped = await backend('session.skip', {
        sessionId, questionId: session.question.id, version: session.version, requestId: started.nextRequestId,
    });
    await backend('job.status', { jobId: skipped.data.jobId });
    return { sessionId, skippedText: session.question.text };
};

// Opens the results screen and logs every call it makes.
const openScreen = async (backend, { canEdit = true, failOpen = false } = {}) => {
    const calls = [];
    const call = async (operation, payload) => {
        calls.push(operation);
        if (operation === 'panel.open' && failOpen) {
            return { ok: false, error: { code: 'NOT_ALLOWED', message: "You can't open this.", retryable: false } };
        }
        const response = await backend(operation, payload);
        if (operation === 'panel.open' && response.ok) return { ...response, data: { ...response.data, canEdit } };
        return response;
    };
    const screen = await renderHook(() => useCriteriaResults(call, { pollMs: 0 }));
    // Wait for the initial read and any resulting draft job, even on busy CI hosts.
    const deadline = Date.now() + 2000;
    while (screen().phase === 'loading' || screen().busy) {
        assert.ok(Date.now() < deadline, 'Results screen did not settle');
        await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    return { screen, calls };
};

const count = (calls, operation) => calls.filter((name) => name === operation).length;

test('finishing shows AI-suggested criteria, with skipped questions as open questions', async () => {
    const world = createWorld();
    const { skippedText } = await startAndSkip(world());
    const { screen, calls } = await openScreen(world());

    assert.equal(screen().phase, 'ready');
    assert.equal(count(calls, 'criteria.draft'), 1);
    assert.ok(screen().results.criteria.length > 0);
    const skipped = screen().results.openDecisions.find((d) => d.text === skippedText);
    assert.equal(skipped.skipped, true);
    assert.ok(!screen().results.criteria.some((c) => c.text.includes(skippedText)));
});

test('coming back later shows the saved results without asking the AI again', async () => {
    const world = createWorld();
    await startAndSkip(world());
    const first = await openScreen(world());
    const later = await openScreen(world());

    assert.equal(count(later.calls, 'criteria.draft'), 0);
    assert.deepEqual(later.screen().results, first.screen().results);
});

test('results are read-only: nothing is edited, saved or approved', async () => {
    const world = createWorld();
    await startAndSkip(world());
    const { screen, calls } = await openScreen(world());

    for (const operation of ['criteria.saveDraft', 'criteria.approve']) assert.equal(count(calls, operation), 0);
    for (const action of ['updateCriterion', 'startApprove', 'confirmApprove', 'editAgain']) {
        assert.equal(screen()[action], undefined);
    }
});

test('a failed AI call keeps the Grill session, and Try again works', async () => {
    const world = createWorld();
    const { sessionId } = await startAndSkip(world(), { answer: 'Editors #draft-failed' });
    const { screen } = await openScreen(world());

    assert.equal(screen().error.code, 'AI_FAILED');
    // 'write' is what makes the screen show Try again.
    assert.equal(screen().error.action, 'write');
    assert.equal(screen().results, null);
    assert.equal((await world()('session.get', { sessionId })).ok, true);

    await act(() => screen().retry());
    assert.equal(screen().error, null);
    assert.ok(screen().results.criteria.length > 0);
});

test('a double click on Try again starts only one AI job', async () => {
    const world = createWorld();
    await startAndSkip(world(), { answer: 'Editors #draft-failed' });
    const { screen, calls } = await openScreen(world());
    const before = count(calls, 'criteria.draft');

    await act(() => Promise.all([screen().retry(), screen().retry()]));
    assert.equal(count(calls, 'criteria.draft') - before, 1);
});

test('people without edit access see saved results but never start the AI', async () => {
    const world = createWorld();
    await startAndSkip(world());
    const viewerBefore = await openScreen(world(), { canEdit: false });
    assert.equal(viewerBefore.screen().results, null);
    assert.equal(count(viewerBefore.calls, 'criteria.draft'), 0);

    await openScreen(world());
    const viewerAfter = await openScreen(world(), { canEdit: false });
    assert.ok(viewerAfter.screen().results.criteria.length > 0);
    assert.equal(count(viewerAfter.calls, 'criteria.draft'), 0);
});

test('without a Grill session, the AI is not asked', async () => {
    const world = createWorld();
    const { screen, calls } = await openScreen(world());
    assert.equal(screen().sessionId, null);
    assert.equal(screen().results, null);
    assert.equal(count(calls, 'criteria.draft'), 0);
});

test('if access cannot be confirmed, no saved results are shown', async () => {
    const world = createWorld();
    await startAndSkip(world());
    await openScreen(world());
    const { screen } = await openScreen(world(), { failOpen: true });
    assert.equal(screen().phase, 'blocked');
    assert.equal(screen().results, null);
});