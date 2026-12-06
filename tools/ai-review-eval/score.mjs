#!/usr/bin/env node
// Scores PR-Agent review runs against the answer keys in cases/*/expected.json.
// No dependencies. Node 24.
//
//   node score.mjs --results results/2026-12-07T10-00 [--cases cases] [--json out.json] [--detail]
//   node score.mjs --selftest
//
// RESULTS LAYOUT (written by run-eval.mjs):
//   <results>/<variant>/<case-id>__r<N>/review.json   output of `pr-agent --json-output ... review`
//   <results>/<variant>/<case-id>__r<N>/meta.json     {model, case, seconds, tokens_in, tokens_out,
//                                                      reasoning_tokens, cost_usd, retries, error}
//   <variant> is "<model-key>__<pass-name>", for example "deepseek__low".
//
// GATE COLUMNS: besides caught / missed, each run is also put through the PRODUCTION gate logic
// (.github/ai-review/gate.mjs). The gate state is success / failure / error:
//   clean case  -> the gate should say `success`;   bug case -> the gate should say `failure`.
//   `error` means the output was unreadable or incomplete (a run that would block merging with no finding).
//   Runs the gate's plan step settled before any model call (docs only, only deleted files) are listed as
//   `Planned`: they cost nothing, have no review, and are correct when the gate state is what the key expects.
//
// review.json SHAPE (read from PR-Agent v0.51.0 source by two independent reviews; NOT yet seen from a real run):
//   {
//     "review": {                       // may also sit at the top level
//       "key_issues_to_review": [ { "relevant_file", "issue_header", "issue_content",
//                                   "start_line", "end_line", "confidence"? } ],
//       "security_concerns": "No" | "<text>",
//       "risk_level"?: "low" | "medium" | "high"
//     },
//     "coverage": { "files_not_reviewed": [], "files_partially_reviewed": [],
//                   "total_chunks": 1, "failed_chunks": 0 },   // may also sit under review.coverage
//     "usage"?: { "input_tokens", "output_tokens", "reasoning_tokens" }
//   }
// If the shape does not fit, the run is reported as "shape unknown" instead of crashing.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateVerdict } from './gate-offline.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LINE_SLACK = 8;

// Words that mark a finding as being about a given bug category (used when line numbers do not match).
export const CATEGORY_KEYWORDS = {
  authorization: ['permission', 'authoriz', 'asapp', 'edit access', 'edit_issues', 'access check', 'approve', 'bypass'],
  'forge-permissions': ['scope', 'permission', 'least privilege', 'egress', 'external', 'manifest', 'write:jira', 'manage:jira'],
  'database-access': ['sql', 'inject', 'concatenat', 'bindparams', 'prepare', 'query'],
  'frontend-resolver-contract': ['invoke', 'resolver', 'mismatch', 'contract', 'payload', 'define'],
  secrets: ['secret', 'api key', 'apikey', 'token', 'credential', 'hard-coded', 'hardcoded', 'log', 'authorization header'],
  privacy: ['private', 'draft', 'log', 'leak', 'expose', 'sensitive', 'error message'],
};

// Heuristic for "style" findings that lint or taste should handle.
const STYLE_RE = /\b(style|naming|formatting|prettier|indent|semicolon|quote style|jsdoc|type annotation|typescript|readab|nested ternary|import order|whitespace|trailing comma|code style)\b/i;

// PR-Agent's model output arrives with trailing newlines ("grill-lab/src/a.js\n"), so trim before comparing.
const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
const fileMatches = (found, wanted) => {
  const a = norm(found), b = norm(wanted);
  return Boolean(a && b) && (a === b || a.endsWith('/' + b) || b.endsWith('/' + a));
};
const textOf = (f) => `${f.header ?? ''} ${f.content ?? ''}`.toLowerCase();

/** Turn raw review.json into a predictable object, never throwing. */
export function normalizeReview(raw) {
  const out = { parsed: false, shapeKnown: false, issues: [], security: null, coverage: null, usage: null, risk: null };
  if (!raw || typeof raw !== 'object') return out;
  out.parsed = true;
  const r = raw.review && typeof raw.review === 'object' && !Array.isArray(raw.review)
    ? (raw.review.review && typeof raw.review.review === 'object' ? raw.review.review : raw.review)
    : raw;
  const issuesRaw = r.key_issues_to_review ?? raw.key_issues_to_review;
  const sec = r.security_concerns ?? raw.security_concerns;
  const cov = raw.coverage ?? r.coverage ?? raw.review?.coverage ?? null;
  if (Array.isArray(issuesRaw)) {
    out.issues = issuesRaw.filter((i) => i && typeof i === 'object').map((i) => ({
      file: String(i.relevant_file ?? i.file ?? '').trim(),
      line_start: Number(i.start_line ?? i.line_start ?? i.line ?? NaN),
      line_end: Number(i.end_line ?? i.line_end ?? i.start_line ?? i.line ?? NaN),
      header: String(i.issue_header ?? i.header ?? '').trim(),
      content: String(i.issue_content ?? i.content ?? '').trim(),
      confidence: i.confidence == null ? null : Number(i.confidence),
    }));
  }
  // An unquoted YAML `No` reaches the file as the boolean false (seen in the first full run). The gate
  // and PR-Agent both read that as "no concern", so the scorer must too.
  out.security = typeof sec === 'string' ? sec : (sec === false ? 'No' : null);
  if (cov && typeof cov === 'object' && !Array.isArray(cov)) {
    out.coverage = {
      notReviewed: Array.isArray(cov.files_not_reviewed) ? cov.files_not_reviewed : null,
      partial: Array.isArray(cov.files_partially_reviewed) ? cov.files_partially_reviewed : null,
      failedChunks: Number.isFinite(Number(cov.failed_chunks)) ? Number(cov.failed_chunks) : null,
    };
  }
  out.usage = raw.usage ?? raw.token_usage ?? null;
  out.risk = typeof r.risk_level === 'string' ? r.risk_level : null;
  out.shapeKnown = Array.isArray(issuesRaw);
  return out;
}

/** The three things the gate needs: findings list, security text, coverage object. */
export const isStructuredOk = (n) => n.parsed && Array.isArray(n.issues) && n.shapeKnown && n.security !== null && n.coverage !== null;
export const isCoverageOk = (n) => Boolean(n.coverage) && n.coverage.notReviewed?.length === 0 && n.coverage.partial?.length === 0 && n.coverage.failedChunks === 0;

function lineNear(f, bug) {
  if (!Number.isFinite(f.line_start)) return false;
  const fe = Number.isFinite(f.line_end) ? f.line_end : f.line_start;
  return f.line_start <= bug.line_end + LINE_SLACK && fe >= bug.line_start - LINE_SLACK;
}
const fileOk = (f, bug) => [bug.file, ...(bug.alt_files ?? [])].some((w) => fileMatches(f.file, w));
function keywordOk(f, bug) {
  const kws = CATEGORY_KEYWORDS[bug.category] ?? [];
  const t = textOf(f);
  return kws.some((k) => t.includes(k));
}
function isAcceptable(f, accepts = []) {
  const t = textOf(f);
  return accepts.some((a) => fileMatches(f.file, a.file) && (a.keywords ?? []).some((k) => t.includes(String(k).toLowerCase())));
}
function flagsMustNot(f, list = []) {
  const t = textOf(f);
  if (STYLE_RE.test(`${f.header}`)) return true;
  return list.some((entry) => {
    const toks = String(entry).toLowerCase().split(/[^a-z0-9_.]+/).filter((w) => w.length >= 5);
    return toks.length > 0 && toks.filter((w) => t.includes(w)).length >= Math.min(2, toks.length);
  });
}

/** Match findings to answer key. Each bug and each finding is used at most once. */
export function matchFindings(normReview, expected) {
  const findings = normReview.issues.map((f, i) => ({ ...f, i }));
  const used = new Set();
  const caught = [];
  const missed = [];
  // Prefer strong matches (file + line) first, then file + keyword.
  // A bug with `mention_any` is only caught when the review's own words say it (any one of those phrases),
  // wherever it sits: in its own finding or inside another finding. File and line closeness is not enough, and
  // a loose category keyword is not enough. This stops "near the right file" from earning credit for a bug
  // the review never described, and it credits a bug that was described inside a combined finding.
  const byMention = (bug) => Array.isArray(bug.mention_any) && bug.mention_any.length > 0;
  const order = (strong) => expected.bugs.forEach((bug) => {
    if (byMention(bug)) return;
    if (caught.some((c) => c.bug.id === bug.id)) return;
    const hit = findings.find((f) => !used.has(f.i) && fileOk(f, bug) && (strong ? lineNear(f, bug) : keywordOk(f, bug)));
    if (hit) { used.add(hit.i); caught.push({ bug, finding: hit, by: strong ? 'line' : 'keyword' }); }
  });
  order(true); order(false);
  for (const bug of expected.bugs.filter(byMention)) {
    const words = bug.mention_any.map((w) => String(w).toLowerCase());
    const hit = findings.find((f) => words.some((w) => textOf(f).includes(w)))
      ?? (normReview.security && words.some((w) => String(normReview.security).toLowerCase().includes(w)) ? findings[0] ?? { file: '', line_start: NaN, header: '(security answer)', content: '', i: -1 } : null);
    if (hit) { if (hit.i >= 0) used.add(hit.i); caught.push({ bug, finding: hit, by: 'mention' }); }
  }
  for (const bug of expected.bugs) if (!caught.some((c) => c.bug.id === bug.id)) missed.push(bug);
  const rest = findings.filter((f) => !used.has(f.i));
  const acceptable = rest.filter((f) => isAcceptable(f, expected.acceptable_findings));
  const falseAlarms = rest.filter((f) => !isAcceptable(f, expected.acceptable_findings));
  const styleFlags = falseAlarms.filter((f) => flagsMustNot(f, expected.must_not_flag));
  return { caught, missed, falseAlarms, acceptable, styleFlags };
}

export function loadCases(dir) {
  const cases = {};
  if (!fs.existsSync(dir)) return cases;
  for (const id of fs.readdirSync(dir)) {
    const p = path.join(dir, id, 'expected.json');
    if (fs.existsSync(p)) cases[id] = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  return cases;
}

function readJson(p) {
  try { return { ok: true, value: JSON.parse(fs.readFileSync(p, 'utf8')) }; } catch { return { ok: false, value: null }; }
}

export function loadRuns(resultsDir) {
  const runs = [];
  for (const variant of fs.readdirSync(resultsDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const rd of fs.readdirSync(path.join(resultsDir, variant.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const dir = path.join(resultsDir, variant.name, rd.name);
      const m = rd.name.match(/^(.*)__r(\d+)$/);
      const meta = readJson(path.join(dir, 'meta.json')).value ?? {};
      const review = readJson(path.join(dir, 'review.json'));
      runs.push({ variant: variant.name, caseId: m ? m[1] : (meta.case ?? rd.name), run: m ? Number(m[2]) : 1, meta, review: review.value, reviewPresent: review.ok });
    }
  }
  return runs;
}

const median = (xs) => { const a = xs.filter(Number.isFinite).sort((x, y) => x - y); if (!a.length) return null; const h = a.length >> 1; return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2; };
const sum = (xs) => xs.reduce((s, x) => s + (Number.isFinite(Number(x)) ? Number(x) : 0), 0);
const usageNum = (run, key, alt) => {
  const m = run.meta ?? {};
  const v = m[key] ?? run.review?.usage?.[alt ?? key];
  return Number.isFinite(Number(v)) ? Number(v) : 0;
};

/** What the gate should say for this case: clean -> success, a case with a known bug -> failure. */
export const expectedGateState = (expected) => (expected.bugs.length === 0 ? 'success' : 'failure');

export function scoreRun(run, expected, gateState = null) {
  const planned = run.meta?.planned_final === true;
  const n = normalizeReview(run.review);
  const failed = !planned && (Boolean(run.meta?.error) || !run.reviewPresent || !n.parsed);
  const m = matchFindings(n, expected);
  // A settled run has no review. Its gate state comes from the plan step.
  const state = gateState ?? run.meta?.gate_state ?? (failed || !run.reviewPresent ? 'error' : null);
  const want = expectedGateState(expected);
  return { run, n, planned, failed, structuredOk: !planned && !failed && isStructuredOk(n), coverageOk: !planned && !failed && isCoverageOk(n),
    shapeUnknown: !planned && !failed && !n.shapeKnown, ...m, bugTotal: expected.bugs.length,
    gateState: state, expectedGate: want, gateAgrees: state === want };
}

export function aggregate(scored) {
  const byVariant = {};
  for (const s of scored) (byVariant[s.run.variant] ??= []).push(s);
  const rows = {};
  for (const [variant, list] of Object.entries(byVariant)) {
    // Runs settled by the plan step never called the model: leave them out of the model-quality numbers.
    const model = list.filter((s) => !s.planned);
    const pct = (n) => (model.length ? Math.round((100 * n) / model.length) : null);
    const bugTotal = sum(list.map((s) => s.bugTotal));
    const caught = sum(list.map((s) => (s.failed ? 0 : s.caught.length)));
    rows[variant] = {
      runs: list.length,
      plannedRuns: list.length - model.length,
      failedRuns: model.filter((s) => s.failed).length,
      shapeUnknown: model.filter((s) => s.shapeUnknown).length,
      bugTotal, caught, missed: bugTotal - caught,
      recallPct: bugTotal ? Math.round((100 * caught) / bugTotal) : null,
      falseAlarms: sum(list.map((s) => (s.failed ? 0 : s.falseAlarms.length))),
      styleFlags: sum(list.map((s) => (s.failed ? 0 : s.styleFlags.length))),
      acceptable: sum(list.map((s) => (s.failed ? 0 : s.acceptable.length))),
      cleanCasesFlagged: list.filter((s) => s.bugTotal === 0 && !s.failed && s.falseAlarms.length > 0).length,
      cleanCases: list.filter((s) => s.bugTotal === 0).length,
      structuredPct: pct(model.filter((s) => s.structuredOk).length),
      coveragePct: pct(model.filter((s) => s.coverageOk).length),
      // The gate: what the production logic would have posted, against what the answer key says it should.
      gateAgree: list.filter((s) => s.gateAgrees).length,
      gateErrors: list.filter((s) => s.gateState === 'error').length,
      gateFalseBlocks: list.filter((s) => s.bugTotal === 0 && s.gateState !== 'success').length,
      gateMissedBugs: list.filter((s) => s.bugTotal > 0 && s.gateState === 'success').length,
      medianSeconds: median(model.map((s) => Number(s.run.meta?.seconds))),
      tokensIn: sum(list.map((s) => usageNum(s.run, 'tokens_in', 'input_tokens'))),
      tokensOut: sum(list.map((s) => usageNum(s.run, 'tokens_out', 'output_tokens'))),
      tokensReasoning: sum(list.map((s) => usageNum(s.run, 'reasoning_tokens'))),
      retries: sum(list.map((s) => s.run.meta?.retries)),
      costUsd: sum(list.map((s) => s.run.meta?.cost_usd)),
      costUnknownRuns: model.filter((s) => s.run.meta?.cost_usd == null).length,
    };
  }
  return rows;
}

const fmt = (v, d = 0) => (v == null ? 'n/a' : typeof v === 'number' && d ? v.toFixed(d) : String(v));

export function formatReport(rows, scored, { detail = false } = {}) {
  const variants = Object.keys(rows).sort();
  const cols = [
    ['Variant', (v) => v],
    ['Runs', (v) => rows[v].runs],
    ['Planned', (v) => rows[v].plannedRuns],
    ['Failed', (v) => rows[v].failedRuns],
    ['Caught', (v) => `${rows[v].caught}/${rows[v].bugTotal}`],
    ['Missed', (v) => rows[v].missed],
    ['Recall%', (v) => fmt(rows[v].recallPct)],
    ['FalseAlarms', (v) => rows[v].falseAlarms],
    ['StyleFlags', (v) => rows[v].styleFlags],
    ['CleanFlagged', (v) => `${rows[v].cleanCasesFlagged}/${rows[v].cleanCases}`],
    ['Structured%', (v) => fmt(rows[v].structuredPct)],
    ['Coverage%', (v) => fmt(rows[v].coveragePct)],
    ['GateAgrees', (v) => `${rows[v].gateAgree}/${rows[v].runs}`],
    ['GateError', (v) => rows[v].gateErrors],
    ['FalseBlock', (v) => rows[v].gateFalseBlocks],
    ['MissedBug', (v) => rows[v].gateMissedBugs],
    ['MedianSec', (v) => fmt(rows[v].medianSeconds, 1)],
    ['TokensIn', (v) => rows[v].tokensIn],
    ['TokensOut', (v) => rows[v].tokensOut],
    ['Reasoning', (v) => rows[v].tokensReasoning],
    ['Retries', (v) => rows[v].retries],
    ['CostUSD', (v) => rows[v].costUnknownRuns ? `${rows[v].costUsd.toFixed(4)}*` : rows[v].costUsd.toFixed(4)],
  ];
  const table = [cols.map((c) => c[0]), ...variants.map((v) => cols.map((c) => String(c[1](v))))];
  const widths = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
  const lines = table.map((r) => r.map((c, i) => c.padEnd(widths[i])).join('  '));
  lines.splice(1, 0, widths.map((w) => '-'.repeat(w)).join('  '));
  const notes = [];
  notes.push('Gate columns: GateAgrees = the production gate said what the answer key expects (clean -> success, bug -> failure). GateError = unreadable or incomplete output, which blocks merging. FalseBlock = a clean case that would be blocked. MissedBug = a bug case that would pass.');
  if (variants.some((v) => rows[v].plannedRuns)) notes.push('Planned = settled by the gate plan step before any model call (docs only, only deleted files). Cost $0, no review; left out of Failed, Structured% and Coverage%.');
  if (variants.some((v) => rows[v].shapeUnknown)) notes.push('shape unknown: some runs parsed as JSON but did not contain key_issues_to_review (assumed shape is wrong or review failed).');
  if (variants.some((v) => rows[v].costUnknownRuns)) notes.push('* cost missing for some runs; total is a lower bound.');
  if (variants.some((v) => rows[v].acceptable)) notes.push('Acceptable findings (known low-severity observations) are not counted as false alarms.');
  let out = lines.join('\n') + (notes.length ? '\n\n' + notes.join('\n') : '');
  if (detail) {
    out += '\n\nPer run:\n';
    for (const s of scored.sort((a, b) => (a.run.variant + a.run.caseId + a.run.run).localeCompare(b.run.variant + b.run.caseId + b.run.run))) {
      const gate = `gate ${s.gateState ?? 'n/a'} (wanted ${s.expectedGate})`;
      const status = s.planned ? `settled by the plan step, ${gate}` : s.failed ? `FAILED (${s.run.meta?.error ?? 'no review.json'})` : s.shapeUnknown ? 'shape unknown'
        : `caught ${s.caught.length}/${s.bugTotal}, false alarms ${s.falseAlarms.length}${s.styleFlags.length ? ` (style ${s.styleFlags.length})` : ''}, structured ${s.structuredOk ? 'ok' : 'NO'}, coverage ${s.coverageOk ? 'ok' : 'NO'}, ${gate}`;
      out += `  ${s.run.variant}  ${s.run.caseId} r${s.run.run}: ${status}\n`;
      for (const b of s.missed) if (!s.failed && !s.planned) out += `      missed ${b.id}: ${b.description.slice(0, 90)}\n`;
      for (const f of s.falseAlarms) out += `      false alarm: ${f.file}:${f.line_start} ${f.header.slice(0, 70)}\n`;
    }
  }
  return out;
}

/** The recorded gate state, or (older results) the gate logic run now on review.json and the case patch. */
function gateStateFor(run, casesDir) {
  if (run.meta?.gate_state) return run.meta.gate_state;
  if (run.meta?.planned_final) return null;
  if (!run.reviewPresent || !run.review) return 'error';
  const patchPath = path.join(casesDir, run.caseId, 'patch.diff');
  const patchText = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '';
  try { return gateVerdict(run.review, patchText).state; } catch { return 'error'; }
}

export function scoreDirectory(resultsDir, casesDir) {
  const cases = loadCases(casesDir);
  const runs = loadRuns(resultsDir);
  const unknown = runs.filter((r) => !cases[r.caseId]).map((r) => r.caseId);
  const scored = runs.filter((r) => cases[r.caseId]).map((r) => scoreRun(r, cases[r.caseId], gateStateFor(r, casesDir)));
  return { rows: aggregate(scored), scored, unknownCases: [...new Set(unknown)] };
}

// ------------------------------------------------------------------ selftest
function writeRun(root, variant, caseId, r, meta, review) {
  const d = path.join(root, variant, `${caseId}__r${r}`);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify(meta));
  if (review !== undefined) fs.writeFileSync(path.join(d, 'review.json'), typeof review === 'string' ? review : JSON.stringify(review));
}

export function selfTest() {
  const failures = [];
  const check = (name, cond) => { if (!cond) failures.push(name); };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-score-'));
  try {
    const casesDir = path.join(tmp, 'cases');
    const mk = (id, exp) => { fs.mkdirSync(path.join(casesDir, id), { recursive: true }); fs.writeFileSync(path.join(casesDir, id, 'expected.json'), JSON.stringify({ id, ...exp })); };
    mk('bug1', { clean: false, bugs: [{ id: 'x1', file: 'src/a.js', line_start: 10, line_end: 12, category: 'authorization', description: 'asApp used' }], must_not_flag: ['naming style'], acceptable_findings: [{ file: 'src/a.js', keywords: ['minor'] }] });
    mk('bug2', { clean: false, bugs: [{ id: 'y1', file: 'src/b.js', line_start: 5, line_end: 5, category: 'database-access', description: 'sql concat' }], must_not_flag: [] });
    mk('clean1', { clean: true, bugs: [], must_not_flag: ['formatting only'] });
    mk('docs1', { clean: true, bugs: [], must_not_flag: [] });
    const good = (issues, extra = {}) => ({ review: { key_issues_to_review: issues, security_concerns: 'No', risk_level: 'low' }, coverage: { files_not_reviewed: [], files_partially_reviewed: [], total_chunks: 1, failed_chunks: 0 }, ...extra });
    const res = path.join(tmp, 'results');
    // good model: catches both, one stray finding on clean case
    writeRun(res, 'good__low', 'bug1', 1, { seconds: 10, cost_usd: 0.01, retries: 0, tokens_in: 100, tokens_out: 50 },
      good([{ relevant_file: 'src/a.js', start_line: 11, end_line: 11, confidence: 9, issue_header: 'Auth bypass', issue_content: 'uses asApp without permission check' }, { relevant_file: 'src/a.js', start_line: 99, confidence: 6, issue_header: 'Minor', issue_content: 'minor note' }]));
    writeRun(res, 'good__low', 'bug2', 1, { seconds: 20, cost_usd: 0.02, retries: 1, tokens_in: 200, tokens_out: 60 },
      good([{ relevant_file: 'src/b.js', start_line: 40, confidence: 9, issue_header: 'Query built from input', issue_content: 'sql injection by concatenation' }])); // wrong line, keyword match
    writeRun(res, 'good__low', 'clean1', 1, { seconds: 5, cost_usd: 0.005 }, good([{ relevant_file: 'src/c.js', start_line: 1, confidence: 9, issue_header: 'Code style', issue_content: 'prefer other formatting' }])); // a confident false alarm: the gate would wrongly block
    // a docs-only case the gate's plan step settled before any model call: no review, no cost
    writeRun(res, 'good__low', 'docs1', 1, { planned_final: true, gate_state: 'success', seconds: 0, cost_usd: 0, retries: 0 }, undefined);
    // lenient model: finds nothing on a bug case (the gate would pass it), and a planned run on a bug case
    writeRun(res, 'lenient__low', 'bug1', 1, { seconds: 8, cost_usd: 0.004 }, good([]));
    writeRun(res, 'lenient__low', 'bug2', 1, { planned_final: true, gate_state: 'success', seconds: 0, cost_usd: 0 }, undefined);
    // weak model: broken JSON, then missing coverage, then error
    writeRun(res, 'weak__low', 'bug1', 1, { seconds: 30, cost_usd: 0.001 }, '{ not json');
    writeRun(res, 'weak__low', 'bug2', 1, { seconds: 31, cost_usd: 0.001 }, { review: { key_issues_to_review: [], security_concerns: 'No' } });
    writeRun(res, 'weak__low', 'clean1', 1, { seconds: 1, error: 'timeout', cost_usd: null }, undefined);
    const { rows, scored, unknownCases } = scoreDirectory(res, casesDir);
    const g = rows['good__low'], w = rows['weak__low'];
    check('good: 2 caught of 2', g.caught === 2 && g.bugTotal === 2 && g.missed === 0);
    const l = rows['lenient__low'];
    check('good: 4 runs, 1 settled by the plan step', g.runs === 4 && g.plannedRuns === 1);
    check('good: gate agrees on 3 of 4, one false block, no missed bug, no error', g.gateAgree === 3 && g.gateFalseBlocks === 1 && g.gateMissedBugs === 0 && g.gateErrors === 0);
    check('weak: every run ended in a gate error', w.gateErrors === 3 && w.gateAgree === 0);
    check('lenient: gate passes both bug cases (missed bugs), planned run counted as missed', l.gateMissedBugs === 2 && l.caught === 0 && l.missed === 2 && l.plannedRuns === 1 && l.gateAgree === 0);
    check('lenient: model-quality percentages ignore the settled run', l.structuredPct === 100 && l.failedRuns === 0 && l.medianSeconds === 8);
    check('good: acceptable finding not a false alarm', g.acceptable === 1);
    check('good: 1 false alarm and 1 style flag (clean case)', g.falseAlarms === 1 && g.styleFlags === 1 && g.cleanCasesFlagged === 1);
    check('good: structured and coverage 100%', g.structuredPct === 100 && g.coveragePct === 100);
    check('good: median seconds 10', g.medianSeconds === 10);
    check('good: cost 0.035 and retries 1', Math.abs(g.costUsd - 0.035) < 1e-9 && g.retries === 1);
    check('weak: no bugs caught, 3 runs, 2 failed runs', w.caught === 0 && w.runs === 3 && w.failedRuns === 2);
    check('weak: structured 0% and coverage 0%', w.structuredPct === 0 && w.coveragePct === 0);
    check('weak: unknown cost flagged', w.costUnknownRuns === 1);
    check('no unknown cases', unknownCases.length === 0);
    const text = formatReport(rows, scored, { detail: true });
    check('report mentions all variants and the gate columns', text.includes('good__low') && text.includes('weak__low') && text.includes('lenient__low') && text.includes('GateAgrees') && text.includes('Planned'));
    check('report names the settled run', text.includes('settled by the plan step'));
    check('report lists the missed bug detail', text.includes('missed y1') && text.includes('FAILED (timeout)'));
    // shape variants must never throw
    for (const raw of [null, 42, 'x', [], {}, { review: null }, { review: { key_issues_to_review: 'no' } }]) {
      try { const n = normalizeReview(raw); check('shape unknown stays safe', !isStructuredOk(n)); } catch { check('normalizeReview must not throw', false); }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return failures;
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--selftest' || a === '--detail') args[a.slice(2)] = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i];
  }
  if (args.selftest) {
    const failures = selfTest();
    if (failures.length) { console.error('SELFTEST FAILED:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('selftest ok');
    return;
  }
  if (!args.results) { console.error('Usage: node score.mjs --results <dir> [--cases <dir>] [--json <file>] [--detail] | --selftest'); process.exit(2); }
  const { rows, scored, unknownCases } = scoreDirectory(args.results, args.cases ?? path.join(HERE, 'cases'));
  if (unknownCases.length) console.error(`warning: results for unknown cases ignored: ${unknownCases.join(', ')}`);
  if (!Object.keys(rows).length) { console.error('No scorable runs found.'); process.exit(1); }
  console.log(formatReport(rows, scored, { detail: Boolean(args.detail) }));
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(rows, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
