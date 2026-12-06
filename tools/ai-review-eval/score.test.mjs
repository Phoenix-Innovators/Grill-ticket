// Run with: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeReview, matchFindings, isStructuredOk, isCoverageOk, selfTest, scoreRun, aggregate, expectedGateState, scoreDirectory } from './score.mjs';

const cov = { files_not_reviewed: [], files_partially_reviewed: [], total_chunks: 1, failed_chunks: 0 };
const bug = (over = {}) => ({ id: 'b', file: 'src/a.js', line_start: 20, line_end: 22, category: 'authorization', description: 'd', ...over });
const issue = (over = {}) => ({ relevant_file: 'src/a.js', start_line: 21, end_line: 21, issue_header: 'h', issue_content: 'c', ...over });

test('selftest passes', () => assert.deepEqual(selfTest(), []));

// Found by re-reading the raw first full run: a bug counted as caught because a nearby finding mentioned a loose
// category word, and a bug counted as missed because it was described inside another finding.
test('a bug with mention_any is credited only when the review says it, wherever it says it', () => {
  const cov = { total_chunks: 1, failed_chunks: 0, files_not_reviewed: [], files_partially_reviewed: [] };
  const mk = (issues) => ({ review: { risk_level: 'high', security_concerns: 'No', key_issues_to_review: issues }, coverage: cov });
  const expected = { id: 'x', clean: false, bugs: [
    { id: 'p', file: 'grill-lab/manifest.yml', line_start: 41, line_end: 41, alt_files: ['grill-lab/src/ai/client.js'], category: 'forge-permissions', mention_any: ['egress', 'external fetch', 'manifest'] },
    { id: 'q', file: 'grill-lab/src/resolvers/index.js', line_start: 12, line_end: 12, category: 'frontend-resolver-contract', mention_any: ['criterion'] },
  ], must_not_flag: [] };
  // Near the right file, with the loose word "external", but never about the missing permission: no credit.
  const loose = mk([{ relevant_file: 'grill-lab/src/ai/client.js', start_line: '15', issue_header: 'Unvalidated model response', issue_content: 'The external model output is returned without checks.', confidence: '9' }]);
  assert.deepEqual(matchFindings(normalizeReview(loose), expected).caught.map((c) => c.bug.id), []);
  // One finding in a different file that also describes the payload mismatch: credit for that bug.
  const combined = mk([{ relevant_file: 'grill-lab/src/frontend/index.jsx\n', start_line: '11', issue_header: 'Contract Mismatch', issue_content: 'The payload sends `criterion` while the resolver reads `payload.criteria`.', confidence: '9' }]);
  assert.deepEqual(matchFindings(normalizeReview(combined), expected).caught.map((c) => c.bug.id), ['q']);
  // The permission bug is credited when the review states it, in its own finding or another.
  const stated = mk([{ relevant_file: 'grill-lab/src/ai/client.js', start_line: '5', issue_header: 'Calls an unlisted host', issue_content: 'The manifest has no external fetch permission, so egress is blocked.', confidence: '8' }]);
  assert.deepEqual(matchFindings(normalizeReview(stated), expected).caught.map((c) => c.bug.id), ['p']);
});

test('an unquoted YAML "No" that arrives as the boolean false is a valid security answer', () => {
  const raw = { review: { risk_level: 'low', security_concerns: false, key_issues_to_review: [] }, coverage: { total_chunks: 1, failed_chunks: 0, files_not_reviewed: [], files_partially_reviewed: [] } };
  assert.ok(isStructuredOk(normalizeReview(raw)));
  raw.review.security_concerns = undefined;
  assert.ok(!isStructuredOk(normalizeReview(raw)), 'a missing field is still not structured');
});

// Found in the first real run: PR-Agent's model output has trailing newlines and text-valued numbers.
// Before this was handled, a correct finding counted as a false alarm and the bug as missed.
test('real output quirks: file names with a trailing newline and line numbers as text still match the answer key', () => {
  const real = {
    review: {
      risk_level: 'high',
      security_concerns: 'Authorization bypass',
      key_issues_to_review: [{ relevant_file: 'grill-lab/src/resolvers/index.js\n', issue_header: 'Authz Bypass\n', issue_content: 'uses asApp()\n', start_line: '15', end_line: '15', confidence: '9' }],
    },
    coverage: { total_chunks: 1, failed_chunks: 0, files_not_reviewed: [], files_partially_reviewed: [] },
  };
  const expected = { id: 'x', clean: false, bugs: [{ id: 'b1', file: 'grill-lab/src/resolvers/index.js', line_start: 15, line_end: 15, category: 'authorization' }], must_not_flag: [] };
  const m = matchFindings(normalizeReview(real), expected);
  assert.equal(m.caught.length, 1);
  assert.equal(m.falseAlarms.length, 0);
});

test('review fields can sit at the top level or under review', () => {
  const top = normalizeReview({ key_issues_to_review: [issue()], security_concerns: 'No', coverage: cov });
  const nested = normalizeReview({ review: { key_issues_to_review: [issue()], security_concerns: 'No' }, coverage: cov });
  const doubly = normalizeReview({ review: { review: { key_issues_to_review: [issue()], security_concerns: 'No' } }, coverage: cov });
  for (const n of [top, nested, doubly]) { assert.equal(n.issues.length, 1); assert.ok(isStructuredOk(n)); assert.ok(isCoverageOk(n)); }
});

test('missing coverage is not structured-ok and not coverage-ok', () => {
  const n = normalizeReview({ review: { key_issues_to_review: [], security_concerns: 'No' } });
  assert.equal(isStructuredOk(n), false);
  assert.equal(isCoverageOk(n), false);
});

test('coverage with skipped files or failed chunks is not coverage-ok', () => {
  for (const bad of [{ ...cov, files_not_reviewed: ['x'] }, { ...cov, files_partially_reviewed: ['x'] }, { ...cov, failed_chunks: 1 }]) {
    assert.equal(isCoverageOk(normalizeReview({ review: { key_issues_to_review: [], security_concerns: 'No' }, coverage: bad })), false);
  }
});

test('garbage input never throws and is reported as unknown shape', () => {
  for (const raw of [null, undefined, 1, 'x', [], {}, { review: [] }]) {
    const n = normalizeReview(raw);
    assert.equal(n.shapeKnown, false);
    assert.equal(isStructuredOk(n), false);
  }
});

test('line match allows 8 lines of slack and no more', () => {
  const near = matchFindings(normalizeReview({ key_issues_to_review: [issue({ start_line: 30, end_line: 30 })] }), { bugs: [bug()] });
  assert.equal(near.caught.length, 1);
  const far = matchFindings(normalizeReview({ key_issues_to_review: [issue({ start_line: 31, end_line: 31 })] }), { bugs: [bug()] });
  assert.equal(far.caught.length, 0);
  assert.equal(far.falseAlarms.length, 1);
});

test('same file with a category keyword counts even on the wrong line', () => {
  const r = matchFindings(normalizeReview({ key_issues_to_review: [issue({ start_line: 200, end_line: 200, issue_content: 'There is no permission check here' })] }), { bugs: [bug()] });
  assert.equal(r.caught[0].by, 'keyword');
});

test('a different file never matches, and alt_files are accepted', () => {
  const other = matchFindings(normalizeReview({ key_issues_to_review: [issue({ relevant_file: 'src/z.js' })] }), { bugs: [bug()] });
  assert.equal(other.caught.length, 0);
  const alt = matchFindings(normalizeReview({ key_issues_to_review: [issue({ relevant_file: 'grill-lab/src/z.js' })] }), { bugs: [bug({ alt_files: ['src/z.js'] })] });
  assert.equal(alt.caught.length, 1);
});

test('one finding cannot catch two bugs', () => {
  const r = matchFindings(normalizeReview({ key_issues_to_review: [issue()] }), { bugs: [bug({ id: 'b1' }), bug({ id: 'b2' })] });
  assert.equal(r.caught.length, 1);
  assert.equal(r.missed.length, 1);
});

test('findings on a clean case are false alarms unless listed as acceptable', () => {
  const exp = { bugs: [], acceptable_findings: [{ file: 'src/a.js', keywords: ['console.log'] }] };
  const r = matchFindings(normalizeReview({ key_issues_to_review: [issue({ issue_content: 'console.log prints request' }), issue({ issue_content: 'other', start_line: 3 })] }), exp);
  assert.equal(r.acceptable.length, 1);
  assert.equal(r.falseAlarms.length, 1);
});

test('a failed run counts every bug as missed', () => {
  const s = scoreRun({ variant: 'v', caseId: 'c', run: 1, meta: { error: 'timeout' }, review: null, reviewPresent: false }, { bugs: [bug()] });
  assert.equal(s.failed, true);
  assert.equal(s.structuredOk, false);
  assert.equal(s.bugTotal, 1);
});

// ---------- gate columns ----------
const run = (over = {}) => ({ variant: 'v__low', caseId: 'c', run: 1, meta: {}, review: null, reviewPresent: false, ...over });
const goodReview = (issues = [], over = {}) => ({ review: { key_issues_to_review: issues, security_concerns: 'No', risk_level: 'low', ...over }, coverage: cov });

test('the gate should pass a clean case and fail a case with a known bug', () => {
  assert.equal(expectedGateState({ bugs: [] }), 'success');
  assert.equal(expectedGateState({ bugs: [bug()] }), 'failure');
});

test('a run settled by the plan step has no review, costs nothing, and is correct when the gate state matches', () => {
  const s = scoreRun(run({ meta: { planned_final: true, gate_state: 'success', cost_usd: 0 } }), { bugs: [] });
  assert.equal(s.planned, true);
  assert.equal(s.failed, false);
  assert.equal(s.gateAgrees, true);
  assert.equal(s.structuredOk, false);
  const rows = aggregate([s]);
  assert.equal(rows['v__low'].plannedRuns, 1);
  assert.equal(rows['v__low'].failedRuns, 0);
  assert.equal(rows['v__low'].structuredPct, null);
  assert.equal(rows['v__low'].medianSeconds, null);
});

test('a settled run on a case with a bug counts the bug as missed and the gate as wrong', () => {
  const s = scoreRun(run({ meta: { planned_final: true, gate_state: 'success' } }), { bugs: [bug()] });
  assert.equal(s.gateAgrees, false);
  const row = aggregate([s])['v__low'];
  assert.equal(row.missed, 1);
  assert.equal(row.gateMissedBugs, 1);
});

test('unreadable output is a gate error, separate from caught and missed', () => {
  const s = scoreRun(run({ meta: { error: 'review.json was not written' } }), { bugs: [bug()] });
  assert.equal(s.gateState, 'error');
  const row = aggregate([s])['v__low'];
  assert.equal(row.gateErrors, 1);
  assert.equal(row.failedRuns, 1);
  assert.equal(row.gateAgree, 0);
});

test('a confident false alarm on a clean case is a false block; a clean pass is not', () => {
  const blocked = scoreRun(run({ review: goodReview([issue({ confidence: 9 })]), reviewPresent: true, meta: { gate_state: 'failure' } }), { bugs: [] });
  const fine = scoreRun(run({ caseId: 'd', review: goodReview(), reviewPresent: true, meta: { gate_state: 'success' } }), { bugs: [] });
  const row = aggregate([blocked, fine])['v__low'];
  assert.equal(row.gateFalseBlocks, 1);
  assert.equal(row.gateAgree, 1);
});

test('results without a recorded gate state are put through the gate logic using the case patch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'score-gate-'));
  try {
    const casesDir = path.join(root, 'cases');
    fs.mkdirSync(path.join(casesDir, 'k1'), { recursive: true });
    fs.writeFileSync(path.join(casesDir, 'k1', 'expected.json'), JSON.stringify({ id: 'k1', clean: true, bugs: [] }));
    // the case deletes src/gone.js; PR-Agent lists it as not reviewed, which the gate must settle
    fs.writeFileSync(path.join(casesDir, 'k1', 'patch.diff'), ['diff --git a/src/gone.js b/src/gone.js', 'deleted file mode 100644', '--- a/src/gone.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-x', 'diff --git a/src/a.js b/src/a.js', '--- a/src/a.js', '+++ b/src/a.js', '@@ -1 +1 @@', '-a', '+b', ''].join('\n'));
    const dir = path.join(root, 'results', 'v__low', 'k1__r1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ seconds: 3, cost_usd: 0.01 }));
    fs.writeFileSync(path.join(dir, 'review.json'), JSON.stringify({ ...goodReview(), coverage: { ...cov, files_not_reviewed: ['src/gone.js'] } }));
    const row = scoreDirectory(path.join(root, 'results'), casesDir).rows['v__low'];
    assert.equal(row.gateAgree, 1);
    assert.equal(row.gateErrors, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
