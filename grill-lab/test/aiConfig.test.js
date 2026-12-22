// #169 / #177: the AI switches are read from Forge variables, and anything but exactly 'true' is off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { aiConfig } from '../src/ai/aiConfig.js';

test('AI and real tickets are off unless set to exactly "true"', () => {
  assert.deepEqual(aiConfig({}), { enabled: false, realTickets: false });
  assert.deepEqual(aiConfig({ AI_ENABLED: 'TRUE', AI_REAL_TICKETS: 'yes' }), { enabled: false, realTickets: false });
  assert.deepEqual(aiConfig({ AI_ENABLED: 'true' }), { enabled: true, realTickets: false });
  assert.deepEqual(aiConfig({ AI_ENABLED: 'true', AI_REAL_TICKETS: 'true' }), { enabled: true, realTickets: true });
});

test('real tickets need the AI on: AI_REAL_TICKETS alone does nothing', () => {
  assert.deepEqual(aiConfig({ AI_REAL_TICKETS: 'true' }), { enabled: false, realTickets: false });
});
