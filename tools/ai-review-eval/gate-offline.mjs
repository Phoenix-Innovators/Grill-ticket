// Runs the PRODUCTION gate logic (.github/ai-review/gate.mjs) offline, on an evaluation case.
// No network, no secrets, no spending. The evaluation uses the same settings and the same decision
// code as the real workflow, so the results say what the real gate would do.
//
//   planCase(patchText)             what the gate's plan step does BEFORE any model call
//   gateVerdict(review, patchText)  what the gate would post after PR-Agent returned `review`
//
// Every case is treated as written by a human on a branch of the same repository (not Dependabot,
// not a fork), so the model is exercised on it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planPullRequest, decideReview, settledFilesFrom, buildPragentSettings } from '../../.github/ai-review/gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GATE_CONFIG_PATH = path.resolve(HERE, '../../.github/ai-review/config.json');
export const GATE_INSTRUCTIONS_PATH = path.resolve(HERE, '../../.github/ai-review/instructions.md');

export const loadGateConfig = () => JSON.parse(fs.readFileSync(GATE_CONFIG_PATH, 'utf8'));

/**
 * Build GitHub's "changed files" list from a unified diff:
 * [{filename, status, additions, deletions, patch, previous_filename?}]
 * `patch` is the text from the first hunk on, or undefined when there is no hunk (binary, mode change).
 */
export function filesFromPatch(patchText) {
  const files = [];
  const blocks = String(patchText).split(/^(?=diff --git )/m).filter((b) => b.startsWith('diff --git '));
  for (const block of blocks) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(block);
    if (!header) continue;
    const [, from, to] = header;
    const deleted = /^deleted file mode /m.test(block);
    const added = /^new file mode /m.test(block);
    const renamed = /^rename from /m.test(block);
    const firstHunk = block.search(/^@@ /m);
    const patch = firstHunk === -1 ? undefined : block.slice(firstHunk).replace(/\n$/, '');
    let additions = 0;
    let deletions = 0;
    for (const line of (patch ?? '').split('\n')) {
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
    files.push({
      filename: deleted ? from : to,
      status: deleted ? 'removed' : added ? 'added' : renamed ? 'renamed' : 'modified',
      additions,
      deletions,
      patch,
      ...(renamed ? { previous_filename: from } : {}),
    });
  }
  return files;
}

const fakePr = () => ({
  draft: false,
  commits: 1,
  user: { login: 'eval-author' },
  head: { sha: '0'.repeat(40), repo: { full_name: 'sandbox/eval' } },
  base: { repo: { full_name: 'sandbox/eval' } },
});

/** {mode:'review'} or {mode:'final', state, description}. A final result means no model call is made. */
export function planCase(patchText, config = loadGateConfig()) {
  return planPullRequest({ pr: fakePr(), files: filesFromPatch(patchText), commits: [], headPrs: [], config });
}

/** The status the gate would post for this review. `review` may be null (missing or unreadable output). */
export function gateVerdict(review, patchText, config = loadGateConfig()) {
  return decideReview({ review, config, settledFiles: settledFilesFrom(filesFromPatch(patchText)) });
}

/** The production PR-Agent settings with only the model and reasoning effort replaced. */
export function evalSettings(modelId, reasoningEffort, instructions, config = loadGateConfig()) {
  return buildPragentSettings({ ...config, model: modelId, reasoningEffort }, instructions);
}
