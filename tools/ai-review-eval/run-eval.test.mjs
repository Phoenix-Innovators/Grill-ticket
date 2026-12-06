// Run with: node --test
// Exercises run-eval.mjs with fake gh/git/docker/OpenRouter. No network, no Docker, no secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  main, loadConfig, loadCases, buildPlan, execute, assertSafeSandbox, redact, estimateWorstCase, parseArgs,
  dockerArgs, containerEnv, instructionsText, SECRET_ENV_NAMES, CONTAINER_FLAGS, upperBoundCost,
} from './run-eval.mjs';
import { buildPragentSettings } from '../../.github/ai-review/gate.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const FAKE_OR_KEY = 'sk-or-test-AAAAAAAAAAAAAAAA';
const FAKE_GH = 'ghp_testTOKEN1234567890abcdef';
const throwingDeps = { exec: () => { throw new Error('exec must not be called'); }, fetchJson: () => { throw new Error('network must not be called'); }, sleep: async () => {}, now: () => 0 };
const cleanCoverage = { files_not_reviewed: [], files_partially_reviewed: [], total_chunks: 1, failed_chunks: 0 };
const goodReview = (coverage = cleanCoverage) => ({
  review: { key_issues_to_review: [], security_concerns: 'No', risk_level: 'low' },
  coverage,
  usage: { input_tokens: 1000, output_tokens: 200, reasoning_tokens: 150 },
});

function fakeDeps({ limit = 5, reportUsage = true, perRun = 0.0123, sandboxPrivate = true, review = goodReview() } = {}) {
  const calls = [];
  let dockerRuns = 0;
  let t = Date.parse('2026-12-07T10:00:00Z');
  return {
    calls,
    sleep: async () => {},
    now: () => (t += 4000),
    fetchJson: async (url, headers) => {
      calls.push(['fetch', url]);
      assert.ok(headers.Authorization.includes(FAKE_OR_KEY));
      return { status: 200, json: { data: { usage: reportUsage ? 1 + dockerRuns * perRun : null, limit, limit_remaining: limit == null ? null : limit - dockerRuns * perRun } } };
    },
    exec: async (cmd, args, o = {}) => {
      calls.push([cmd, ...args.map((a) => String(a))]);
      if (cmd === 'gh' && args[0] === 'auth') return { code: 0, stdout: FAKE_GH + '\n', stderr: '' };
      if (cmd === 'docker' && args[0] === 'version') return { code: 0, stdout: '27.0', stderr: '' };
      if (cmd === 'gh' && args[0] === 'api') return { code: 0, stdout: JSON.stringify({ private: sandboxPrivate, branch: 'main' }), stderr: '' };
      if (cmd === 'gh' && args[0] === 'repo') { fs.mkdirSync(args[3], { recursive: true }); return { code: 0, stdout: '', stderr: '' }; }
      if (cmd === 'gh' && args[1] === 'create') return { code: 0, stdout: 'https://github.com/o/sandbox/pull/7\n', stderr: '' };
      if (cmd === 'docker' && args[0] === 'run') {
        dockerRuns += 1;
        const v = args[args.indexOf('-v') + 1].replace(':/out', '');
        // the container receives secrets only through env, never on the command line
        assert.ok(!args.join(' ').includes(FAKE_OR_KEY) && !args.join(' ').includes(FAKE_GH));
        assert.equal(o.env.OPENROUTER__KEY, FAKE_OR_KEY);
        // the same container limits as the real workflow, and an output folder the container can write to
        const joined = args.join(' ');
        assert.ok(joined.includes('--cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 3g'), 'container flags');
        assert.equal(fs.statSync(v).mode & 0o777, 0o777, 'output folder must be writable by the container');
        // --json-output comes BEFORE the command, which is the last argument
        assert.ok(args.indexOf('--json-output') < args.lastIndexOf('review') && args.at(-1) === 'review');
        // production settings reach the container, including the ones added after the first review
        for (const n of ['IGNORE__GLOB', 'CONFIG__REPO_CONTEXT_FILES', 'CONFIG__IGNORE_PR_TITLE', 'CONFIG__CUSTOM_MODEL_MAX_TOKENS', 'CONFIG__PROPAGATE_COMMAND_ERRORS', 'GITHUB_ACTIONS']) {
          assert.ok(args.some((a, i) => a === n && args[i - 1] === '-e'), `${n} is forwarded`);
        }
        assert.equal(o.env.IGNORE__GLOB, '[]');
        assert.equal(o.env.CONFIG__USE_REPO_SETTINGS_FILE, 'false');
        assert.equal(o.env.GITHUB_ACTIONS, 'true');
        fs.writeFileSync(path.join(v, 'review.json'), JSON.stringify(review));
        return { code: 0, stdout: `calling model with key ${FAKE_OR_KEY}\nretrying once`, stderr: `token ${FAKE_GH}` };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
}
const baseOpts = (out, over = {}) => ({ execute: true, sandbox: 'acme/ai-eval-sandbox', maxSpend: 5, confirmMaxSpend: 5, out, models: ['deepseek'], passes: ['low'], cases: ['c02'], runs: 1, ...over });
const plan = (opts) => { const cfg = loadConfig(); return { cfg, runs: buildPlan(cfg, loadCases(path.join(HERE, 'cases')), opts) }; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ai-eval-test-'));
const env = { OPENROUTER_API_KEY: FAKE_OR_KEY };

test('dry run prints the plan and calls nothing', async () => {
  const lines = [];
  const r = await main(['--models', 'deepseek,glm', '--cases', 'b01,c02'], { env: {}, deps: throwingDeps, log: (l) => lines.push(l) });
  assert.equal(r.executed, false);
  assert.equal(r.runs.length, 4);
  const text = lines.join('\n');
  assert.match(text, /DRY RUN: nothing was executed/);
  assert.match(text, /Worst case total/);
  assert.match(text, /production gate settings/);
  assert.ok(!text.includes('sk-or'));
});

test('dry run lists every forwarded name, the container limits and the chmod step', async () => {
  const lines = [];
  await main(['--models', 'deepseek', '--cases', 'b01'], { env: {}, deps: throwingDeps, log: (l) => lines.push(l) });
  const text = lines.join('\n');
  for (const n of ['CONFIG__REPO_CONTEXT_FILES', 'CONFIG__IGNORE_PR_TITLE', 'IGNORE__GLOB', 'CONFIG__CUSTOM_MODEL_MAX_TOKENS', 'CONFIG__PROPAGATE_COMMAND_ERRORS', 'GITHUB_ACTIONS']) {
    assert.ok(text.includes(`-e ${n}`), n);
  }
  assert.ok(text.includes('--cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 3g'));
  assert.match(text, /chmod 777/);
  assert.ok(text.indexOf('--json-output') < text.indexOf(' review\n') + 1);
});

test('the dry run says plainly that the run never passes the cap and suggests a slice', async () => {
  const lines = [];
  await main([], { env: {}, deps: throwingDeps, log: (l) => lines.push(l) });
  const text = lines.join('\n');
  assert.match(text, /never passes the cap/);
  assert.match(text, /--cases b01,b03,c01/);
  assert.match(text, /Optional later runs .* stop at the same cap/);
  assert.match(text, /settled by the plan step/);
});

test('--models and --cases select a small slice; typos are errors, not a silently smaller run', () => {
  const cfg = loadConfig();
  const cases = loadCases(path.join(HERE, 'cases'));
  const slice = buildPlan(cfg, cases, parseArgs(['--models', 'deepseek,glm,sonnet', '--cases', 'b01,b03,c02']));
  assert.equal(slice.length, 9);
  assert.deepEqual([...new Set(slice.map((r) => r.model.key))].sort(), ['deepseek', 'glm', 'sonnet']);
  assert.throws(() => buildPlan(cfg, cases, parseArgs(['--models', 'deepseek,gpt'])), /Unknown --models: gpt/);
  assert.throws(() => buildPlan(cfg, cases, parseArgs(['--cases', 'zzz'])), /matched nothing for: zzz/);
  assert.throws(() => buildPlan(cfg, cases, parseArgs(['--passes', 'ultra'])), /Unknown --passes/);
  const cost = slice.reduce((s, r) => s + r.worstUsd, 0);
  assert.ok(cost < 5, `a 3x3 slice should fit under the cap, got $${cost.toFixed(2)}`);
});

test('the container settings ARE the production settings; only model and effort differ', () => {
  const cfg = loadConfig();
  // A candidate that differs from whichever model production currently uses, and a pass that differs from its effort.
  const sonnet = cfg.models.find((m) => m.model !== cfg.gate.model);
  const otherPass = cfg.passes.find((p) => p.reasoningEffort !== cfg.gate.reasoningEffort);
  const env1 = containerEnv(cfg, sonnet, otherPass, 'x');
  const prod = buildPragentSettings({ ...cfg.gate, model: sonnet.model, reasoningEffort: otherPass.reasoningEffort }, 'x');
  assert.deepEqual(env1, prod);
  const base = buildPragentSettings(cfg.gate, 'x');
  const differing = Object.keys(env1).filter((k) => env1[k] !== base[k]);
  assert.deepEqual(differing.sort(), ['CONFIG__MODEL', 'CONFIG__REASONING_EFFORT']);
  assert.ok(!('hostEnv' in cfg), 'no second copy of the settings in models.json');
  assert.equal(cfg.pragentImage, cfg.gate.pragentImage);
  // the review instructions are the production file, not a copy
  assert.equal(instructionsText(cfg), fs.readFileSync(path.join(HERE, '../../.github/ai-review/instructions.md'), 'utf8').trim());
});

test('cases: at least 16, clean and buggy mix, and every case has a patch and answer key', () => {
  const cases = loadCases(path.join(HERE, 'cases'));
  assert.ok(cases.length >= 16);
  assert.ok(cases.filter((c) => c.expected.clean).length >= 7);
  assert.ok(cases.filter((c) => !c.expected.clean).length >= 6);
  for (const c of cases) assert.equal(c.expected.clean, c.expected.bugs.length === 0, c.id);
});

test('the gate settles docs-only cases before any model call, and sends mixed and deleted-file cases to the model', () => {
  const cases = Object.fromEntries(loadCases(path.join(HERE, 'cases')).map((c) => [c.id, c]));
  assert.equal(cases['c01-clean-docs'].plan.mode, 'final');
  assert.equal(cases['c01-clean-docs'].plan.state, 'success');
  for (const id of ['c06-clean-docs-and-code', 'c07-clean-delete-file', 'b01-authz-asapp-no-edit-check', 'r02-real-pr-98-lint-plugin-bump']) {
    assert.equal(cases[id].plan.mode, 'review', id);
  }
  const runs = plan(baseOpts('x', { cases: ['c01', 'c06'], models: ['glm'] })).runs;
  assert.equal(runs.find((r) => r.case.id.startsWith('c01')).worstUsd, 0);
  assert.ok(runs.find((r) => r.case.id.startsWith('c06')).worstUsd > 0);
});

test('refuses the real repository and malformed sandbox names', () => {
  assert.throws(() => assertSafeSandbox('Phoenix-Innovators/Grill-ticket'), /real repository/);
  assert.throws(() => assertSafeSandbox('phoenix-innovators/grill-ticket'), /real repository/);
  assert.throws(() => assertSafeSandbox('nonsense'), /owner\/repo/);
  assert.equal(assertSafeSandbox('acme/box'), 'acme/box');
});

test('execute refuses without explicit spend confirmation, key, limit or private sandbox', async () => {
  const { cfg, runs } = plan(baseOpts('x'));
  const log = () => {};
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x', { confirmMaxSpend: undefined }), env, deps: fakeDeps(), log }), /confirm-max-spend/);
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x'), env: {}, deps: fakeDeps(), log }), /OPENROUTER_API_KEY/);
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x'), env, deps: fakeDeps({ limit: null }), log }), /credit limit/);
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x'), env, deps: fakeDeps({ limit: 50 }), log }), /credit limit/);
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x'), env, deps: fakeDeps({ sandboxPrivate: false }), log }), /private/);
  await assert.rejects(execute({ cfg, runs, opts: baseOpts('x', { sandbox: 'phoenix-innovators/grill-ticket' }), env, deps: fakeDeps(), log }), /real repository/);
});

test('full fake run: measures cost, records the gate state, writes meta/review, redacts secrets, cleans up', async () => {
  const out = tmp();
  const opts = baseOpts(out, { cases: ['c02', 'b01'] });
  const { cfg, runs } = plan(opts);
  const lines = [];
  const deps = fakeDeps();
  const res = await execute({ cfg, runs, opts, env, deps, log: (l) => lines.push(l) });
  assert.equal(res.done.length, 2);
  assert.ok(Math.abs(res.spent - 0.0246) < 1e-6);
  const dir = path.join(out, 'deepseek__low', 'c02-clean-extract-function__r1');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  assert.equal(meta.error, null);
  assert.ok(Math.abs(meta.cost_usd - 0.0123) < 1e-6);
  assert.equal(meta.tokens_in, 1000);
  assert.equal(meta.reasoning_tokens, 150);
  assert.ok(meta.retries >= 1);
  assert.equal(meta.gate_state, 'success', 'clean review of a clean case: the gate passes it');
  assert.ok(!meta.planned_final);
  assert.ok(fs.existsSync(path.join(dir, 'review.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'out')));
  const log = fs.readFileSync(path.join(dir, 'run.log'), 'utf8');
  assert.ok(!log.includes(FAKE_OR_KEY) && !log.includes(FAKE_GH));
  assert.ok(!lines.join('\n').includes(FAKE_OR_KEY) && !lines.join('\n').includes(FAKE_GH));
  assert.ok(deps.calls.some((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'close'));
  assert.ok(deps.calls.some((c) => c[0] === 'git' && c.includes('--delete')));
  // the scorer can read what the runner wrote, including the gate columns
  const { scoreDirectory } = await import('./score.mjs');
  const s = scoreDirectory(out, path.join(HERE, 'cases'));
  const row = s.rows['deepseek__low'];
  assert.equal(row.runs, 2);
  assert.equal(row.structuredPct, 100);
  assert.equal(row.caught, 0);
  assert.equal(row.gateAgree, 1, 'the clean case agrees; the bug case that came back empty does not');
  assert.equal(row.gateMissedBugs, 1);
  assert.equal(row.gateErrors, 0);
  fs.rmSync(out, { recursive: true, force: true });
});

test('a docs-only case is settled by the plan step: no PR, no model call, no spend, scored as correct', async () => {
  const out = tmp();
  const opts = baseOpts(out, { cases: ['c01'] });
  const { cfg, runs } = plan(opts);
  assert.equal(runs.length, 1);
  const deps = fakeDeps();
  const res = await execute({ cfg, runs, opts, env, deps, log: () => {} });
  assert.equal(res.spent, 0);
  assert.ok(!deps.calls.some((c) => c[0] === 'docker' && c[1] === 'run'), 'no model call');
  assert.ok(!deps.calls.some((c) => c[0] === 'gh' && c[1] === 'pr'), 'no pull request');
  const meta = JSON.parse(fs.readFileSync(path.join(out, 'deepseek__low', 'c01-clean-docs__r1', 'meta.json'), 'utf8'));
  assert.equal(meta.planned_final, true);
  assert.equal(meta.gate_state, 'success');
  assert.equal(meta.cost_usd, 0);
  const { scoreDirectory } = await import('./score.mjs');
  const row = scoreDirectory(out, path.join(HERE, 'cases')).rows['deepseek__low'];
  assert.equal(row.plannedRuns, 1);
  assert.equal(row.gateAgree, 1);
  assert.equal(row.falseAlarms, 0);
  assert.equal(row.failedRuns, 0);
  assert.equal(row.structuredPct, null, 'no model run, so no structured-output percentage');
  fs.rmSync(out, { recursive: true, force: true });
});

test('a deleted file that PR-Agent lists as "not reviewed" is settled by the gate; a real unreviewed file is not', async () => {
  const run = async (listed) => {
    const out = tmp();
    const opts = baseOpts(out, { cases: ['c07'] });
    const { cfg, runs } = plan(opts);
    const deps = fakeDeps({ review: goodReview({ ...cleanCoverage, files_not_reviewed: listed }) });
    await execute({ cfg, runs, opts, env, deps, log: () => {} });
    const meta = JSON.parse(fs.readFileSync(path.join(out, 'deepseek__low', 'c07-clean-delete-file__r1', 'meta.json'), 'utf8'));
    fs.rmSync(out, { recursive: true, force: true });
    return meta.gate_state;
  };
  assert.equal(await run(['grill-lab/src/db/status.js']), 'success');
  assert.equal(await run(['grill-lab/src/db/runner.js']), 'error');
});

test('unreadable or incomplete output is recorded as a gate error', async () => {
  const out = tmp();
  const opts = baseOpts(out, { cases: ['c02'] });
  const { cfg, runs } = plan(opts);
  const deps = fakeDeps({ review: { review: { key_issues_to_review: [], security_concerns: 'No', risk_level: 'low' } } }); // no coverage
  await execute({ cfg, runs, opts, env, deps, log: () => {} });
  const meta = JSON.parse(fs.readFileSync(path.join(out, 'deepseek__low', 'c02-clean-extract-function__r1', 'meta.json'), 'utf8'));
  assert.equal(meta.gate_state, 'error');
  assert.match(meta.gate_description, /coverage/);
  fs.rmSync(out, { recursive: true, force: true });
});

test('hard spend cap stops before a run that could pass it', async () => {
  const out = tmp();
  const opts = baseOpts(out, { maxSpend: 0.01, confirmMaxSpend: 0.01, models: ['sonnet'], cases: ['r02'] });
  const { cfg, runs } = plan(opts);
  assert.ok(runs[0].worstUsd > 0.01);
  const deps = fakeDeps({ limit: 0.01 });
  const res = await execute({ cfg, runs, opts, env, deps, log: () => {} });
  assert.equal(res.done.length, 0);
  assert.ok(!deps.calls.some((c) => c[0] === 'docker' && c[1] === 'run'));
  fs.rmSync(out, { recursive: true, force: true });
});

test('the runner never STARTS a run whose worst-case estimate would pass the cap (the key\'s own limit is the hard backstop)', async () => {
  const out = tmp();
  const opts = baseOpts(out, { maxSpend: 1.5, confirmMaxSpend: 1.5, models: ['sonnet'], cases: ['b', 'c'], runs: 1 });
  const { cfg, runs } = plan(opts);
  const deps = fakeDeps({ limit: 1.5, perRun: 0.2 }); // real cost stays under the worst-case estimate here
  const res = await execute({ cfg, runs, opts, env, deps, log: () => {} });
  assert.ok(res.spent <= 1.5, `spent $${res.spent}`);
  assert.ok(res.done.filter((m) => !m.planned_final).length < runs.filter((r) => !r.planned).length, 'later runs were skipped');
  fs.rmSync(out, { recursive: true, force: true });
});

test('when OpenRouter has not reported the spend yet, an upper-bound estimate is counted and the run carries on', async () => {
  const out = tmp();
  const { cfg, runs } = plan(baseOpts(out, { cases: ['c02', 'c03'] }));
  const deps = fakeDeps();
  deps.fetchJson = async () => ({ status: 200, json: { data: { usage: 1, limit: 5, limit_remaining: 4 } } }); // never moves
  const res = await execute({ cfg, runs, opts: baseOpts(out, { cases: ['c02', 'c03'] }), env, deps, log: () => {} });
  const modelRuns = res.done.filter((m) => !m.planned_final);
  assert.equal(modelRuns.length, 2, 'the second run still happens');
  for (const m of modelRuns) {
    assert.equal(m.cost_source, 'estimate_upper_bound');
    assert.ok(m.cost_usd > 0 && m.cost_usd < 0.05);
    assert.match(m.cost_note, /lower or equal/);
  }
  assert.ok(res.spent > 0);
});

test('upperBoundCost uses the highest provider price and never undercounts', () => {
  const cfg = loadConfig();
  const ds = cfg.models.find((m) => m.key === 'deepseek');
  const p = ds.priceUsdPerMillion;
  assert.equal(upperBoundCost(ds, 1e6, 0, 0), p.inputMax);
  assert.equal(upperBoundCost(ds, 0, 1e6, 0), p.outputMax);
  assert.ok(upperBoundCost(ds, 2776, 804, null) > (2776 * p.inputMin + 804 * p.outputMin) / 1e6);
  assert.equal(upperBoundCost(ds, null, 5, 0), null);
});

test('stops when cost cannot be measured and the tokens used are unknown', async () => {
  const out = tmp();
  const { cfg, runs } = plan(baseOpts(out, { cases: ['c02', 'c03'] }));
  const deps = fakeDeps({ review: { ...goodReview(), usage: {} } });
  deps.fetchJson = async () => ({ status: 200, json: { data: { usage: null, limit: 5, limit_remaining: 5 } } });
  const res = await execute({ cfg, runs, opts: baseOpts(out, { cases: ['c02', 'c03'] }), env, deps, log: () => {} });
  assert.equal(res.done.length, 1);
  assert.match(res.done[0].error, /cost/i);
});

test('at the end the runner compares its count with what the key really spent, and warns if it was more', async () => {
  const out = tmp();
  const { cfg, runs } = plan(baseOpts(out));
  const lines = [];
  const res = await execute({ cfg, runs, opts: baseOpts(out), env, deps: fakeDeps({ perRun: 0.0123 }), log: (l) => lines.push(l) });
  assert.ok(res.reconciled > 0);
  assert.ok(fs.existsSync(path.join(res.resultsRoot, 'summary.json')));
  assert.ok(lines.some((l) => /OpenRouter says this key spent/.test(l)));
  assert.ok(!lines.some((l) => /WARNING/.test(l)));
  // A key that quietly spent far more than was counted must raise a warning.
  const out2 = tmp();
  const lines2 = [];
  const deps2 = fakeDeps({ perRun: 0.0123 });
  let reads = 0;
  const realFetch = deps2.fetchJson;
  deps2.fetchJson = async (u, h) => { const r = await realFetch(u, h); reads += 1; if (reads > 4) r.json.data.usage += 3; return r; };
  await execute({ cfg, runs: plan(baseOpts(out2)).runs, opts: baseOpts(out2), env, deps: deps2, log: (l) => lines2.push(l) });
  assert.ok(lines2.some((l) => /WARNING: the key spent MORE/.test(l)), lines2.join('\n'));
});

test('helpers', () => {
  assert.equal(redact('abc SECRETVALUE1 def', ['SECRETVALUE1']), 'abc <redacted> def');
  const cfg = loadConfig();
  const args = dockerArgs(cfg, [...SECRET_ENV_NAMES, 'CONFIG__MODEL'], '/o', 'https://x/pull/1');
  assert.ok(args.includes(cfg.pragentImage) && args.includes('--json-output') && args.at(-1) === 'review');
  assert.ok(args.indexOf('--json-output') < args.indexOf('review'));
  assert.deepEqual(CONTAINER_FLAGS, ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '3g']);
  assert.ok(estimateWorstCase(cfg.models[2], 'low', 40000, cfg) > estimateWorstCase(cfg.models[0], 'low', 40000, cfg));
  assert.equal(parseArgs([]).maxSpend, 5);
  assert.throws(() => parseArgs(['--max-spend', '0']));
});
