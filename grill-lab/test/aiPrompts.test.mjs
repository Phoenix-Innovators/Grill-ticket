// #169: the system prompts the app sends must match the prompt docs word for word.
// If a doc changes, copy its "System prompt" block into src/ai/prompts.mjs in the same change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLARIFICATION_PROMPT, CRITERIA_PROMPT } from '../src/ai/prompts.mjs';

// The docs live at the repo root, one level above the Forge app.
const doc = (name) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), 'utf8');

// The fenced ```text block that follows the "## System prompt" heading.
const systemPromptOf = (markdown) => {
  const match = /## System prompt.*?```text\n([\s\S]*?)\n```/s.exec(markdown);
  assert.ok(match, 'the doc has a "## System prompt" heading followed by a ```text block');
  return match[1];
};

test('the question prompt matches docs/ai-clarification-prompt.md', () => {
  assert.equal(CLARIFICATION_PROMPT, systemPromptOf(doc('ai-clarification-prompt.md')));
});

test('the criteria prompt matches docs/ai-acceptance-criteria-prompt.md', () => {
  assert.equal(CRITERIA_PROMPT, systemPromptOf(doc('ai-acceptance-criteria-prompt.md')));
});
