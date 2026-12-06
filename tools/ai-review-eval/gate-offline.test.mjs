// Run with: node --test
// Checks the offline bridge to the production gate: reading a patch as GitHub's file list, the plan
// step's early decisions, and the verdict. No network, no Docker, no secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { filesFromPatch, planCase, gateVerdict, loadGateConfig } from './gate-offline.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO_ROOT = path.resolve(HERE, '../..'); // git apply only looks at paths under its working directory
const casePatch = (id) => fs.readFileSync(path.join(HERE, 'cases', id, 'patch.diff'), 'utf8');
const cleanCoverage = { files_not_reviewed: [], files_partially_reviewed: [], total_chunks: 1, failed_chunks: 0 };
const review = (coverage = cleanCoverage, over = {}) => ({ review: { key_issues_to_review: [], security_concerns: 'No', risk_level: 'low', ...over }, coverage });

test('filesFromPatch agrees with git on the number of added and removed lines for every case', () => {
  for (const id of fs.readdirSync(path.join(HERE, 'cases'))) {
    const file = path.join(HERE, 'cases', id, 'patch.diff');
    const numstat = execFileSync('git', ['apply', '--numstat', file], { encoding: 'utf8', cwd: REPO_ROOT }).trim().split('\n').filter(Boolean)
      .map((l) => l.split('\t')).map(([a, d, name]) => ({ a: Number(a), d: Number(d), name }));
    const mine = filesFromPatch(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(mine.map((f) => [f.additions, f.deletions]), numstat.map((n) => [n.a, n.d]), id);
    assert.deepEqual(mine.map((f) => f.filename), numstat.map((n) => n.name), id);
  }
});

test('filesFromPatch reads deleted, added, renamed and hunk-less files', () => {
  const diff = [
    'diff --git a/old/gone.js b/old/gone.js', 'deleted file mode 100644', 'index 1..0', '--- a/old/gone.js', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-a', '-b',
    'diff --git a/new.js b/new.js', 'new file mode 100644', 'index 0..1', '--- /dev/null', '+++ b/new.js', '@@ -0,0 +1 @@', '+x',
    'diff --git a/before.js b/after.js', 'similarity index 100%', 'rename from before.js', 'rename to after.js',
    '',
  ].join('\n');
  const [gone, added, renamed] = filesFromPatch(diff);
  assert.deepEqual([gone.filename, gone.status, gone.deletions, gone.additions], ['old/gone.js', 'removed', 2, 0]);
  assert.deepEqual([added.filename, added.status, added.additions], ['new.js', 'added', 1]);
  assert.deepEqual([renamed.filename, renamed.status, renamed.previous_filename, renamed.patch], ['after.js', 'renamed', 'before.js', undefined]);
});

test('plan step: docs-only is settled with a visible message; code and mixed changes go to the model', () => {
  const docs = planCase(casePatch('c01-clean-docs'));
  assert.equal(docs.mode, 'final');
  assert.equal(docs.state, 'success');
  assert.match(docs.description, /Nothing for the AI to review/);
  for (const id of ['c06-clean-docs-and-code', 'c07-clean-delete-file', 'c02-clean-extract-function', 'b02-forge-scope-too-broad', 'r01-real-pr-109-db-migrations']) {
    assert.equal(planCase(casePatch(id)).mode, 'review', id);
  }
});

test('plan step: a patch that only deletes files is settled, and the policy can be switched off', () => {
  const onlyDelete = ['diff --git a/x.js b/x.js', 'deleted file mode 100644', '--- a/x.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-a', ''].join('\n');
  assert.equal(planCase(onlyDelete).state, 'success');
  assert.equal(planCase(onlyDelete, { ...loadGateConfig(), allowNothingToReview: false }).state, 'error');
});

test('verdict: deleted files in the coverage list are settled for c07, but not for a patch that deletes nothing', () => {
  const listed = review({ ...cleanCoverage, files_not_reviewed: ['grill-lab/src/db/status.js'] });
  assert.equal(gateVerdict(listed, casePatch('c07-clean-delete-file')).state, 'success');
  assert.equal(gateVerdict(listed, casePatch('c06-clean-docs-and-code')).state, 'error');
});

test('verdict: missing output is an error, a confident finding blocks, an empty clean review passes', () => {
  const p = casePatch('b01-authz-asapp-no-edit-check');
  assert.equal(gateVerdict(null, p).state, 'error');
  assert.equal(gateVerdict(review(cleanCoverage, { key_issues_to_review: [{ confidence: 9 }] }), p).state, 'failure');
  assert.equal(gateVerdict(review(), p).state, 'success');
});
