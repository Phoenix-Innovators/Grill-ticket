import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSyntheticAI } from '../src/ai/synthetic-ai.js';

test('only fixed synthetic messages reach the adapter and errors stay private', async (t) => {
  const old = process.env.OPENROUTER_API_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = old;
  });
  const denied = { ok: false, error: { code: 'AI_UNAVAILABLE', message: 'AI unavailable.', retryable: false } };
  const adapter = t.mock.fn(async () => true);
  delete process.env.OPENROUTER_API_KEY;
  assert.deepEqual(await checkSyntheticAI(adapter), denied);
  process.env.OPENROUTER_API_KEY = 'invalid\nheader';
  assert.deepEqual(await checkSyntheticAI(adapter), denied);
  process.env.OPENROUTER_API_KEY = 'TEST_MARKER';
  assert.deepEqual(await checkSyntheticAI(adapter, { synthetic: true, title: 'private' }), denied);
  assert.equal(adapter.mock.callCount(), 0);
  assert.deepEqual(await checkSyntheticAI(adapter), { ok: true });
  const [messages, headers] = adapter.mock.calls[0].arguments;
  assert.equal(headers.Authorization, 'Bearer TEST_MARKER');
  assert.doesNotMatch(JSON.stringify(messages), /TEST_MARKER/);
  assert.deepEqual(messages.map(m => m.role), ['system', 'user']);
  assert.match(messages[0].content, /untrusted/);
  assert.deepEqual(JSON.parse(messages[1].content), {
    title: 'Sort imaginary planets', description: 'Show planets in alphabetical order.',
    status: 'Open', userAnswers: [],
  });
  assert.deepEqual(await checkSyntheticAI(async () => { throw Error('TEST_MARKER private'); }), denied);
  assert.deepEqual(await checkSyntheticAI(async () => ({ body: 'TEST_MARKER' })), denied);
});
