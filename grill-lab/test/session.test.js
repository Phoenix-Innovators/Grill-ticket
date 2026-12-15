// BE-03 (#12): tests for the pure Grill Session rules in src/grill/session.js.
// Run with: npm test   (or: node --test test/session.test.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerQuestion, skipQuestion, revisitQuestion,
  pauseSession, resumeSession, finishSession,
  getProgress, toView,
} from '../src/grill/session.js';

// Builds a fresh two-question session for each test so tests never affect each other.
function makeSession(overrides = {}) {
  return {
    id: 's1',
    status: 'active',
    version: 1,
    currentQuestionId: 'q1',
    questions: [
      { id: 'q1', ordinal: 1, text: 'What is the goal?', why: 'Goal clarity', state: 'unanswered', answer: null },
      { id: 'q2', ordinal: 2, text: 'Who uses it?', why: 'Behavior', state: 'unanswered', answer: null },
    ],
    ...overrides,
  };
}

test('answer saves the answer and moves to the next question', () => {
  const next = answerQuestion(makeSession(), { questionId: 'q1', answer: 'Reduce triage time' });
  assert.equal(next.questions[0].state, 'answered');
  assert.equal(next.questions[0].answer, 'Reduce triage time');
  assert.equal(next.currentQuestionId, 'q2');
});

test('answers are saved exactly as typed', () => {
  const s = answerQuestion(makeSession(), { questionId: 'q1', answer: '  keep my spaces  ' });
  assert.equal(s.questions[0].answer, '  keep my spaces  ');
});

test('empty answer is rejected', () => {
  assert.throws(() => answerQuestion(makeSession(), { questionId: 'q1', answer: '  ' }), { code: 'INVALID_INPUT' });
});

test('question from another session is not found', () => {
  assert.throws(() => answerQuestion(makeSession(), { questionId: 'other', answer: 'x' }), { code: 'NOT_FOUND' });
});

test('skip does not count as answered', () => {
  const p = getProgress(skipQuestion(makeSession(), { questionId: 'q1' }));
  assert.equal(p.answered, 0);
  assert.equal(p.skipped, 1);
});

test('skip, revisit, then answer resolves the skipped question', () => {
  const skipped = skipQuestion(makeSession(), { questionId: 'q1' });
  const { session, previousAnswer } = revisitQuestion(skipped, { questionId: 'q1' });
  assert.equal(session.currentQuestionId, 'q1');
  assert.equal(previousAnswer, null);
  const p = getProgress(answerQuestion(session, { questionId: 'q1', answer: 'Now I know' }));
  assert.equal(p.answered, 1);
  assert.equal(p.skipped, 0);
});

test('revisit returns the previous answer', () => {
  const s = answerQuestion(makeSession(), { questionId: 'q1', answer: 'First' });
  assert.equal(revisitQuestion(s, { questionId: 'q1' }).previousAnswer, 'First');
});

test('answered question cannot be skipped', () => {
  const s = answerQuestion(makeSession(), { questionId: 'q1', answer: 'Done' });
  assert.throws(() => skipQuestion(s, { questionId: 'q1' }), { code: 'INVALID_INPUT' });
});

test('pause blocks changes, pausing twice is a no-op, resume allows changes', () => {
  const paused = pauseSession(makeSession());
  assert.equal(paused.status, 'paused');
  assert.equal(pauseSession(paused), paused);
  assert.throws(() => answerQuestion(paused, { questionId: 'q1', answer: 'x' }), { code: 'CONFLICT' });
  assert.doesNotThrow(() => answerQuestion(resumeSession(paused), { questionId: 'q1', answer: 'x' }));
});

test('finish sets complete and finishing twice is a no-op', () => {
  const done = finishSession(makeSession());
  assert.equal(done.status, 'complete');
  assert.equal(finishSession(done), done);
});

test('finish turns the open question into skipped and clears the current question', () => {
  const done = finishSession(answerQuestion(makeSession(), { questionId: 'q1', answer: 'a' }));
  assert.equal(done.questions[1].state, 'skipped');
  assert.equal(done.currentQuestionId, null);
  assert.equal(toView(done).question, null);
});

test('a complete session rejects every change', () => {
  const done = finishSession(makeSession());
  assert.throws(() => answerQuestion(done, { questionId: 'q1', answer: 'x' }), { code: 'CONFLICT' });
  assert.throws(() => skipQuestion(done, { questionId: 'q1' }), { code: 'CONFLICT' });
  assert.throws(() => revisitQuestion(done, { questionId: 'q1' }), { code: 'CONFLICT' });
  assert.throws(() => pauseSession(done), { code: 'CONFLICT' });
  assert.throws(() => resumeSession(done), { code: 'CONFLICT' });
});

test('skipped questions are still listed after finishing', () => {
  const done = finishSession(skipQuestion(makeSession(), { questionId: 'q1' }));
  assert.deepEqual(toView(done).skipped, [
    { id: 'q1', text: 'What is the goal?' },
    { id: 'q2', text: 'Who uses it?' },
  ]);
});

test('toView returns exactly the fields the screen uses', () => {
  const view = toView(answerQuestion(makeSession(), { questionId: 'q1', answer: 'a' }));
  assert.deepEqual(Object.keys(view).sort(), ['answered', 'id', 'question', 'skipped', 'status', 'version']);
  assert.deepEqual(view.question, { id: 'q2', text: 'Who uses it?', why: 'Behavior' });
  assert.deepEqual(view.answered, [{ id: 'q1', text: 'What is the goal?', answer: 'a' }]);
});

test('progress label uses counts, never a percentage or "of"', () => {
  const s = skipQuestion(answerQuestion(makeSession(), { questionId: 'q1', answer: 'a' }), { questionId: 'q2' });
  const { label } = getProgress(s);
  assert.equal(label, '1 answered · 1 skipped · 0 open');
  assert.doesNotMatch(label, /%|\bof\b/);
});

test('original session is never changed', () => {
  const original = makeSession();
  const snapshot = structuredClone(original);
  answerQuestion(original, { questionId: 'q1', answer: 'a' });
  skipQuestion(original, { questionId: 'q2' });
  pauseSession(original);
  finishSession(original);
  assert.deepEqual(original, snapshot);
});
