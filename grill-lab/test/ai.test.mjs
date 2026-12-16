import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReply } from '../src/ai/checkReply.mjs';
import { callModel } from '../src/ai/callModel.mjs';
import { MAX_TEXT_CHARS } from '../src/ai/settings.mjs';

const request = {
    profile: 'clarification',
    type: 'question',
    sources: [{ id: 'ticket-1', text: 'Add a login page. Users sign in with email and password.' }],
};

const goodReply = {
    schemaVersion: '1',
    profile: 'clarification',
    type: 'question',
    statements: [
        { id: 'st-1', text: 'The ticket asks for a login page.', kind: 'fact', sourceIds: ['ticket-1'] },
    ],
    sources: [{ id: 'ticket-1', excerpt: 'Add a login page.' }],
    payload: {
        action: 'ask',
        question: 'What should happen when the password is wrong?',
        why: 'The ticket does not say how sign-in errors are shown.',
        clarity: [
            { area: 'goal', state: 'clear' },
            { area: 'behavior', state: 'needs_attention' },
            { area: 'dependencies', state: 'needs_attention' },
            { area: 'constraints', state: 'needs_attention' },
            { area: 'definition_of_done', state: 'needs_attention' },
        ],
    },
};

test('checkReply: a valid reply passes', () => {
    const result = checkReply(JSON.stringify(goodReply), request);
    assert.equal(result.ok, true);
});

test('checkReply: text that is not JSON fails', () => {
    const result = checkReply('Sure! Here is your question.', request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: JSON with extra text around it fails', () => {
    const text = 'Here you go: ' + JSON.stringify(goodReply);
    const result = checkReply(text, request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a reply missing a required field fails', () => {
    const reply = structuredClone(goodReply);
    delete reply.statements;
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a field with the wrong type fails', () => {
    const reply = structuredClone(goodReply);
    reply.statements = 'not a list';
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a reply with an unknown field fails', () => {
    const reply = structuredClone(goodReply);
    reply.payload.approved = true;
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a reply of a different type than requested fails', () => {
    const otherRequest = structuredClone(request);
    otherRequest.type = 'follow_up';
    const result = checkReply(JSON.stringify(goodReply), otherRequest);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a reply naming a source we did not send fails', () => {
    const reply = structuredClone(goodReply);
    reply.sources.push({ id: 'ticket-2' });
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a quote that is not in the source fails', () => {
    const reply = structuredClone(goodReply);
    reply.sources[0].excerpt = 'Add a signup page.';
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test ('checkReply: a statement naming an unlisted source fails', () => {
    const reply = structuredClone(goodReply);
    reply.statements[0].sourceIds = ['ticket-2'];
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: blank text fails', () => {
    const reply = structuredClone(goodReply);
    reply.payload.question = '   ';
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: text over the size limit fails', () => {
    const reply = structuredClone(goodReply);
    reply.payload.why = 'a'.repeat(MAX_TEXT_CHARS + 1);
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: two statements with the same id fail', () => {
    const reply = structuredClone(goodReply);
    reply.statements.push({ id: 'st-1', text: 'The ticket mentions passwords.', kind: 'fact', sourceIds: ['ticket-1'] });
    const result = checkReply(JSON.stringify(reply), request);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});

test('checkReply: a criteriaStatus that does not match the request fails', () => {
    const guidanceRequest = {
        profile: 'technical_analysis',
        type: 'guidance',
        sources: [{ id: 'code-1', text: 'Made-up export function listRows() {}' }],
        criteriaStatus: 'approved',
    };
    const guidanceReply = {
        schemaVersion: '1',
        profile: 'technical_analysis',
        type: 'guidance',
        statements: [],
        sources: [{ id: 'code-1' }],
        payload: {
            criteriaStatus: 'approved',
            steps: [{ text: 'Add an export action beside the list filters.', kind: 'proposal', sourceIds: ['code-1'] }],
            codeExamples: [],
            verification: ['Export a list and open the file.'],
        },
    };
    assert.equal(checkReply(JSON.stringify(guidanceReply), guidanceRequest).ok, true);

    guidanceReply.payload.criteriaStatus = 'not_approved';
    const result = checkReply(JSON.stringify(guidanceReply), guidanceRequest);
    assert.deepEqual(result, { ok: false, code: 'AI_FAILED' });
});
