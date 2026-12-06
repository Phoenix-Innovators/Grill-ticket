#!/usr/bin/env node
// Runs the PR-Agent review evaluation: models x cases, against a SANDBOX repo.
// No dependencies. Node 24.
//
// SAFE BY DEFAULT: with no flags this only prints the plan and a worst-case cost. It makes no network
// calls, runs no commands, and reads no secrets. Real runs need ALL of:
//   --execute --sandbox <owner/repo> --confirm-max-spend <same number as --max-spend>
// plus OPENROUTER_API_KEY in the environment, `gh` logged in, and Docker. The values are never printed.
//
//   node run-eval.mjs                                   # dry run, prints the plan
//   node run-eval.mjs --models deepseek,glm --cases b01,b02 --runs 2
//   node run-eval.mjs --execute --sandbox my-org/ai-eval-sandbox --max-spend 5 --confirm-max-spend 5
//
// What one real run does:
//   1. In the sandbox clone, make branch eval-base/* at the case's base commit and eval-head/* with the
//      case patch applied, push both, and open a PR (head into base).
//   2. Read OpenRouter key usage (GET /api/v1/key), run the PINNED PR-Agent image with --json-output,
//      read key usage again. The difference is the ACTUAL billed cost, including reasoning and retries.
//   3. Save review.json, meta.json and a redacted run.log under results/<stamp>/<model>__<pass>/<case>__r<N>/
//   4. Close the PR and delete both branches.
// It stops before any run whose worst case would take the total past --max-spend.
//
// ONE SOURCE OF TRUTH: the PR-Agent settings, the pinned image and the decision logic come from
// .github/ai-review/ (the production gate). Only the model and the reasoning effort differ per run.
// Cases the gate resolves BEFORE any model call (docs only, deleted files only, ...) are recorded as
// `planned_final`, cost nothing, and are scored as the gate would decide them.
//
//   --models deepseek,glm,sonnet   which models (default: all)       --cases b01,c01   case id prefixes
//   --passes low,high              reasoning passes (default: low)   --runs 2           repeats per case

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadGateConfig, planCase, gateVerdict, evalSettings, GATE_INSTRUCTIONS_PATH } from './gate-offline.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL_REPO = 'phoenix-innovators/grill-ticket';
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/** models.json (model facts and prices) plus the production gate settings (image, token limits). */
export const loadConfig = (dir = HERE) => {
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'));
  const gate = loadGateConfig();
  return { ...cfg, gate, pragentImage: gate.pragentImage };
};

export function loadCases(casesDir) {
  return fs.readdirSync(casesDir).sort().filter((id) => fs.existsSync(path.join(casesDir, id, 'patch.diff'))).map((id) => {
    const patchPath = path.join(casesDir, id, 'patch.diff');
    const expected = JSON.parse(fs.readFileSync(path.join(casesDir, id, 'expected.json'), 'utf8'));
    const patchText = fs.readFileSync(patchPath, 'utf8');
    // What the production gate decides before any model call. mode 'final' = no model run, no cost.
    return { id, patchPath, patchChars: patchText.length, base: expected.base ?? 'origin/main', expected, plan: planCase(patchText) };
  });
}

/** Worst-case USD for one run: biggest input price, biggest output price, reasoning headroom, and one retry. */
export function estimateWorstCase(model, passName, patchChars, cfg) {
  const e = cfg.estimate;
  const maxModelTokens = Number(cfg.gate.maxModelTokens ?? 100000);
  const inTokens = Math.min(maxModelTokens, Math.ceil(patchChars / e.charsPerToken) + e.promptOverheadTokens);
  const outTokens = Math.ceil(e.maxOutputTokens * (e.reasoningOutputMultiplier[passName] ?? 4));
  const p = model.priceUsdPerMillion;
  return ((inTokens * p.inputMax + outTokens * p.outputMax) / 1e6) * e.retryFactor;
}

export function buildPlan(cfg, cases, opts) {
  const wantModels = opts.models ?? cfg.models.map((m) => m.key);
  const wantPasses = opts.passes ?? [cfg.passes[0].name];
  // A typo must not silently shrink the run.
  const unknownModels = wantModels.filter((k) => !cfg.models.some((m) => m.key === k));
  if (unknownModels.length) throw new Error(`Unknown --models: ${unknownModels.join(', ')}. Known: ${cfg.models.map((m) => m.key).join(', ')}`);
  const unknownPasses = wantPasses.filter((k) => !cfg.passes.some((p) => p.name === k));
  if (unknownPasses.length) throw new Error(`Unknown --passes: ${unknownPasses.join(', ')}. Known: ${cfg.passes.map((p) => p.name).join(', ')}`);
  const noCase = (opts.cases ?? []).filter((p) => !cases.some((c) => c.id.startsWith(p)));
  if (noCase.length) throw new Error(`--cases matched nothing for: ${noCase.join(', ')}`);
  const wantCases = opts.cases ? cases.filter((c) => opts.cases.some((p) => c.id.startsWith(p))) : cases;
  const runs = [];
  for (const m of cfg.models.filter((x) => wantModels.includes(x.key)))
    for (const pass of cfg.passes.filter((x) => wantPasses.includes(x.name)))
      for (const c of wantCases)
        for (let r = 1; r <= (opts.runs ?? cfg.runsPerCase); r++) {
          const planned = c.plan.mode === 'final';
          runs.push({ variant: `${m.key}__${pass.name}`, model: m, pass, case: c, run: r, planned,
            worstUsd: planned ? 0 : estimateWorstCase(m, pass.name, c.patchChars, cfg) });
        }
  return runs;
}

export function assertSafeSandbox(slug) {
  if (!slug || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) throw new Error('--sandbox must look like owner/repo');
  if (slug.toLowerCase() === REAL_REPO) throw new Error('Refusing to run against the real repository. Use a separate sandbox repo.');
  return slug;
}

/** Remove every known secret value from text. */
export function redact(text, secrets) {
  let out = String(text ?? '');
  for (const s of secrets.filter((x) => x && x.length >= 8)) out = out.split(s).join('<redacted>');
  return out;
}

/** The production review instructions (the same text the real workflow sends). */
export function instructionsText(cfg, dir = HERE) {
  void dir;
  return fs.existsSync(GATE_INSTRUCTIONS_PATH) ? fs.readFileSync(GATE_INSTRUCTIONS_PATH, 'utf8').trim() : cfg.fallbackInstructions;
}

/** Non-secret settings for the container: exactly the production settings; only model and effort differ. */
export function containerEnv(cfg, model, pass, instructions) {
  return evalSettings(model.model, pass.reasoningEffort, instructions, cfg.gate);
}
/** Secrets are forwarded by NAME only (`-e NAME`), so values never appear in a command line.
 *  GITHUB_ACTIONS lets PR-Agent find its own bot login, as in the real workflow. */
export const SECRET_ENV_NAMES = ['OPENROUTER__KEY', 'GITHUB__USER_TOKEN', 'GITHUB_ACTIONS'];
/** The same container limits as .github/workflows/ai-review.yml. */
export const CONTAINER_FLAGS = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '3g'];

export function dockerArgs(cfg, envNames, outDir, prUrl) {
  // --json-output must come BEFORE the command (PR-Agent rejects it otherwise).
  return ['run', '--rm', ...CONTAINER_FLAGS, ...envNames.flatMap((n) => ['-e', n]), '-v', `${outDir}:/out`, cfg.pragentImage,
    '--pr_url', prUrl, '--json-output', '/out/review.json', 'review'];
}

function printPlan(cfg, runs, opts, log) {
  const modelRuns = runs.filter((r) => !r.planned);
  const plannedIds = [...new Set(runs.filter((r) => r.planned).map((r) => r.case.id))];
  log(`Evaluation plan (${opts.execute ? 'EXECUTE' : 'DRY RUN'})`);
  log(`  PR-Agent image : ${cfg.pragentImage}`);
  log(`  Settings       : the production gate settings (.github/ai-review/config.json); only model and effort differ`);
  log(`  Models         : ${[...new Set(runs.map((r) => r.model.key))].join(', ')}`);
  log(`  Passes         : ${[...new Set(runs.map((r) => r.pass.name))].join(', ')}`);
  log(`  Cases          : ${[...new Set(runs.map((r) => r.case.id))].length}`);
  log(`  Runs           : ${runs.length} (${modelRuns.length} call the model, ${runs.length - modelRuns.length} are settled by the plan step)`);
  if (plannedIds.length) {
    log(`  Settled before any model call (cost $0, scored as the gate decides): ${plannedIds.join(', ')}`);
  }
  const byVariant = {};
  for (const r of modelRuns) byVariant[r.variant] = (byVariant[r.variant] ?? 0) + r.worstUsd;
  log('  Worst case per variant (highest provider price, 2x retry, reasoning headroom):');
  for (const [v, usd] of Object.entries(byVariant)) log(`    ${v.padEnd(16)} $${usd.toFixed(2)}`);
  const total = modelRuns.reduce((s, r) => s + r.worstUsd, 0);
  log(`  Worst case total: $${total.toFixed(2)}   Hard cap: $${opts.maxSpend}`);
  if (total > opts.maxSpend) {
    log('  NOTE: the worst case is above the cap. The runner never passes the cap: it stops BEFORE any run whose worst case would take the');
    log('        total past it, so the later runs would simply not happen. Start with a slice, for example');
    log('        --models deepseek,glm,sonnet --cases b01,b03,c01 , then widen.');
  }
  log('  Optional later runs (the high pass, repeat runs) are never started automatically. They are separate commands and stop at the same cap.');
  const ex = modelRuns[0];
  if (ex) {
    log('\nExample steps for the first model run (secrets are forwarded by name, values never printed):');
    log(`  git clone https://github.com/<sandbox>.git && git checkout -b eval-base/... ${ex.case.base} && git checkout -b eval-head/...`);
    log(`  git apply ${path.relative(HERE, ex.case.patchPath)} && git commit && git push origin eval-base/... eval-head/...`);
    log('  gh pr create --repo <sandbox> --base eval-base/... --head eval-head/... --title "[eval] ..."');
    log(`  GET ${OPENROUTER_KEY_URL}   (before)`);
    const env = containerEnv(cfg, ex.model, ex.pass, '<instructions>');
    log('  chmod 777 <out>   # the container runs without extra privileges and must be able to write review.json');
    log('  ' + ['docker', ...dockerArgs(cfg, [...SECRET_ENV_NAMES, ...Object.keys(env)], '<out>', '<pr-url>')].join(' '));
    log('    settings: ' + Object.entries(env).filter(([k]) => k !== 'PR_REVIEWER__EXTRA_INSTRUCTIONS').map(([k, v]) => `${k}=${v}`).join(' '));
    log('    forwarded names: ' + [...SECRET_ENV_NAMES, ...Object.keys(env)].join(' '));
    log(`  GET ${OPENROUTER_KEY_URL}   (after)  -> actual cost = usage difference`);
    log('  then: run the gate logic offline on review.json and record the gate state (success / failure / error) in meta.json');
    log('  gh pr close --delete-branch ; git push origin --delete eval-base/...');
  }
  if (!opts.execute) log('\nDRY RUN: nothing was executed and no network calls were made. See README.md before using --execute.');
}

// ------------------------------------------------------------------ real execution
const defaultDeps = () => ({
  exec: (cmd, args, { env, cwd, input } = {}) => new Promise((resolve) => {
    const p = spawn(cmd, args, { env: env ?? process.env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', (e) => resolve({ code: 127, stdout, stderr: String(e.message) }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
    p.stdin.end(input ?? '');
  }),
  fetchJson: async (url, headers) => { const r = await fetch(url, { headers }); return { status: r.status, json: await r.json().catch(() => null) }; },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});

const POLL_MS = 5000; // OpenRouter's key usage can lag; wait between reads
const POLLS = 8; // up to 40 s per run
const RECONCILE_POLLS = 12; // up to 60 s at the end of the whole run

/**
 * A cost that can never be too low: the HIGHEST provider price for the tokens used. Used only when
 * OpenRouter has not reported the spend yet. Reasoning tokens are added on top (they may already be
 * inside the output count, which only makes this safer).
 */
export function upperBoundCost(model, tokensIn, tokensOut, reasoning) {
  const p = model?.priceUsdPerMillion;
  if (!p || tokensIn == null || tokensOut == null) return null;
  return (tokensIn * p.inputMax + (tokensOut + (reasoning ?? 0)) * p.outputMax) / 1e6;
}

/** usage = total USD spent by the key, or null if OpenRouter did not report it. */
async function keyInfo(deps, key) {
  const { status, json } = await deps.fetchJson(OPENROUTER_KEY_URL, { Authorization: `Bearer ${key}` });
  const d = json?.data ?? {};
  return { status, usage: Number.isFinite(Number(d.usage)) && d.usage !== null ? Number(d.usage) : null, limit: d.limit ?? null, remaining: d.limit_remaining ?? null };
}

export async function execute({ cfg, runs, opts, env, deps, log }) {
  assertSafeSandbox(opts.sandbox);
  if (Number(opts.confirmMaxSpend) !== Number(opts.maxSpend)) throw new Error('--confirm-max-spend must equal --max-spend (explicit approval of the cap).');
  const orKey = env.OPENROUTER_API_KEY;
  if (!orKey) throw new Error('OPENROUTER_API_KEY is not set (use a dedicated key with a $5 limit).');
  const gh = await deps.exec('gh', ['auth', 'token']);
  const ghToken = (env.GH_TOKEN || gh.stdout || '').trim();
  if (!ghToken) throw new Error('GitHub login not found. Run `gh auth login` or set GH_TOKEN.');
  if ((await deps.exec('docker', ['version', '--format', '{{.Server.Version}}'])).code !== 0) throw new Error('Docker is not available.');
  const secrets = [orKey, ghToken];
  const repo = await deps.exec('gh', ['api', `repos/${opts.sandbox}`, '--jq', '{private:.private,branch:.default_branch}']);
  if (repo.code !== 0) throw new Error(`Cannot read sandbox ${opts.sandbox}: ${redact(repo.stderr, secrets).trim()}`);
  const meta = JSON.parse(repo.stdout);
  if (!meta.private && !opts.allowPublicSandbox) throw new Error('Sandbox repo must be private (or pass --allow-public-sandbox).');
  const first = await keyInfo(deps, orKey);
  if (first.usage === null && first.remaining === null) throw new Error('OpenRouter did not report key usage; cannot measure cost or enforce the cap.');
  if (!opts.skipKeyLimitCheck && !(Number(first.limit) > 0 && Number(first.limit) <= Number(opts.maxSpend))) {
    throw new Error(`The OpenRouter key must have its own credit limit of at most $${opts.maxSpend} (found ${first.limit ?? 'none'}).`);
  }

  const stamp = new Date(deps.now()).toISOString().replace(/[:.]/g, '-');
  const resultsRoot = path.resolve(opts.out ?? path.join(HERE, 'results', stamp));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-sandbox-'));
  const cloneEnv = { ...env, GH_TOKEN: ghToken };
  const clone = await deps.exec('gh', ['repo', 'clone', opts.sandbox, work + '/repo'], { env: cloneEnv });
  if (clone.code !== 0) throw new Error(`Clone failed: ${redact(clone.stderr, secrets).trim()}`);
  const repoDir = path.join(work, 'repo');
  const git = (...a) => deps.exec('git', ['-c', 'user.name=ai-review-eval', '-c', 'user.email=eval@example.invalid', ...a], { cwd: repoDir, env: cloneEnv });
  // Let git push use the same GitHub login as `gh` (the token is read by gh, never written to disk by us).
  await git('config', '--local', 'credential.helper', '!gh auth git-credential');
  const instructions = instructionsText(cfg);
  let spent = 0;
  const done = [];
  log(`Results folder: ${resultsRoot}`);

  for (const r of runs) {
    // Settled by the gate's plan step before any model call: record it, spend nothing, open no PR.
    if (r.planned) {
      const pid = `${r.case.id}__r${r.run}`;
      const pdir = path.join(resultsRoot, r.variant, pid);
      fs.mkdirSync(pdir, { recursive: true });
      const pm = { model: r.model.model, case: r.case.id, pass: r.pass.name, run: r.run, seconds: 0, tokens_in: 0, tokens_out: 0, reasoning_tokens: 0,
        cost_usd: 0, retries: 0, error: null, planned_final: true, gate_state: r.case.plan.state, gate_description: r.case.plan.description };
      fs.writeFileSync(path.join(pdir, 'meta.json'), JSON.stringify(pm, null, 2));
      done.push(pm);
      log(`${r.variant} ${pid}: settled by the plan step (${pm.gate_state}) | $0.0000 | total $${spent.toFixed(4)}`);
      continue;
    }
    if (spent + r.worstUsd > opts.maxSpend) { log(`STOP: next run could pass the $${opts.maxSpend} cap (spent $${spent.toFixed(4)}, worst case $${r.worstUsd.toFixed(2)}).`); break; }
    const id = `${r.case.id}__r${r.run}`;
    const dir = path.join(resultsRoot, r.variant, id);
    fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
    fs.chmodSync(path.join(dir, 'out'), 0o777); // the container has no extra privileges and must be able to write here
    const tag = `${r.variant}-${id}-${stamp}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 90);
    const baseBranch = `eval-base/${tag}`, headBranch = `eval-head/${tag}`;
    const m = { model: r.model.model, case: r.case.id, pass: r.pass.name, run: r.run, seconds: null, tokens_in: null, tokens_out: null, reasoning_tokens: null, cost_usd: null, retries: 0, error: null };
    let prUrl = null;
    try {
      const baseRef = /^[0-9a-f]{7,40}$/.test(r.case.base) ? r.case.base : `origin/${meta.branch}`;
      for (const step of [['fetch', '--all', '--quiet'], ['checkout', '-q', '-B', baseBranch, baseRef], ['checkout', '-q', '-b', headBranch],
        ['apply', '--index', path.resolve(r.case.patchPath)], ['commit', '-q', '-m', `eval: ${r.case.id}`], ['push', '-q', 'origin', baseBranch, headBranch]]) {
        const s = await git(...step);
        if (s.code !== 0) throw new Error(`git ${step[0]} failed: ${redact(s.stderr, secrets).trim().slice(0, 300)}`);
      }
      const pr = await deps.exec('gh', ['pr', 'create', '--repo', opts.sandbox, '--base', baseBranch, '--head', headBranch, '--title', `[eval] ${r.case.id} ${r.variant}`, '--body', 'Automated evaluation PR. Safe to delete.'], { env: cloneEnv });
      if (pr.code !== 0) throw new Error(`gh pr create failed: ${redact(pr.stderr, secrets).trim().slice(0, 300)}`);
      prUrl = pr.stdout.trim().split('\n').pop();
      m.pr_url = prUrl;

      const before = await keyInfo(deps, orKey);
      const cenv = containerEnv(cfg, r.model, r.pass, instructions);
      const runEnv = { ...env, ...cenv, OPENROUTER__KEY: orKey, GITHUB__USER_TOKEN: ghToken, GITHUB_ACTIONS: 'true' };
      const t0 = deps.now();
      const out = await deps.exec('docker', dockerArgs(cfg, [...SECRET_ENV_NAMES, ...Object.keys(cenv)], path.join(dir, 'out'), prUrl), { env: runEnv });
      m.seconds = Math.round((deps.now() - t0) / 100) / 10;
      const log_ = redact(`${out.stdout}\n${out.stderr}`, secrets);
      fs.writeFileSync(path.join(dir, 'run.log'), log_);
      m.retries = (log_.match(/\b(retry|retrying|fallback|attempt \d+)\b/gi) ?? []).length;
      if (out.code !== 0) m.error = `pr-agent exit ${out.code}`;
      const outFile = path.join(dir, 'out', 'review.json');
      if (fs.existsSync(outFile)) {
        fs.copyFileSync(outFile, path.join(dir, 'review.json'));
        try {
          const u = JSON.parse(fs.readFileSync(outFile, 'utf8')).usage ?? {};
          m.tokens_in = u.input_tokens ?? u.prompt_tokens ?? null;
          m.tokens_out = u.output_tokens ?? u.completion_tokens ?? null;
          m.reasoning_tokens = u.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens ?? null;
        } catch { m.error ??= 'review.json is not valid JSON'; }
      } else m.error ??= 'review.json was not written';

      // What the production gate would post for this output (unreadable or incomplete output is an `error`).
      let parsedReview = null;
      try { parsedReview = JSON.parse(fs.readFileSync(path.join(dir, 'review.json'), 'utf8')); } catch { parsedReview = null; }
      const patchText = fs.readFileSync(r.case.patchPath, 'utf8');
      const verdict = gateVerdict(m.error && !parsedReview ? null : parsedReview, patchText, cfg.gate);
      m.gate_state = verdict.state;
      m.gate_description = verdict.description;

      // OpenRouter usage can lag behind the last request, so poll for a while.
      const measure = (b, a) => (b.usage !== null && a.usage !== null ? a.usage - b.usage
        : b.remaining !== null && a.remaining !== null ? b.remaining - a.remaining : null);
      let after = await keyInfo(deps, orKey);
      for (let i = 0; i < POLLS && !(measure(before, after) > 0); i++) { await deps.sleep(POLL_MS); after = await keyInfo(deps, orKey); }
      const cost = measure(before, after);
      if (cost !== null && cost > 0) {
        m.cost_usd = Math.round(cost * 1e6) / 1e6;
        m.cost_source = 'measured';
      } else {
        // Not reported yet. Count a safe upper bound so the cap stays enforceable, and say so.
        const bound = upperBoundCost(r.model, m.tokens_in, m.tokens_out, m.reasoning_tokens);
        if (bound !== null) {
          m.cost_usd = Math.round(bound * 1e6) / 1e6;
          m.cost_source = 'estimate_upper_bound';
          m.cost_note = 'OpenRouter had not reported this spend yet, so the highest provider price times the tokens used is counted. The real cost is lower or equal.';
        } else if (m.error) {
          m.cost_usd = 0; // a run that failed before any model call may cost nothing
          m.cost_source = 'none';
        } else {
          throw new Error('Could not measure cost; stopping so the cap stays enforceable.');
        }
      }
      spent += m.cost_usd;
    } catch (e) {
      m.error = redact(e.message, secrets);
    } finally {
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m, null, 2));
      fs.rmSync(path.join(dir, 'out'), { recursive: true, force: true });
      if (prUrl && !opts.keepPrs) await deps.exec('gh', ['pr', 'close', prUrl, '--delete-branch'], { env: cloneEnv });
      if (!opts.keepPrs) await git('push', '-q', 'origin', '--delete', baseBranch);
      await git('checkout', '-q', '--detach');
    }
    done.push(m);
    log(`${r.variant} ${id}: ${m.error ? 'ERROR ' + m.error : 'ok'} | ${m.seconds}s | $${(m.cost_usd ?? 0).toFixed(4)} | total $${spent.toFixed(4)}`);
    if (m.error && /cost/i.test(m.error) && m.cost_usd === null) break;
  }
  fs.rmSync(work, { recursive: true, force: true });
  // Reconcile against what OpenRouter says the key really spent (usage can lag, so wait until it stops moving).
  let reconciled = null;
  if (done.some((m) => !m.planned_final)) {
    try {
      let last = await keyInfo(deps, orKey);
      for (let i = 0; i < RECONCILE_POLLS; i++) {
        await deps.sleep(POLL_MS);
        const now = await keyInfo(deps, orKey);
        const settled = now.usage === last.usage && now.remaining === last.remaining;
        last = now;
        if (settled) break;
      }
      const delta = last.usage !== null && first.usage !== null ? last.usage - first.usage
        : last.remaining !== null && first.remaining !== null ? first.remaining - last.remaining : null;
      if (delta !== null) {
        reconciled = Math.round(delta * 1e6) / 1e6;
        const summary = { counted_usd: Math.round(spent * 1e6) / 1e6, key_usage_usd: reconciled, runs: done.length, limit_remaining: last.remaining };
        fs.writeFileSync(path.join(resultsRoot, 'summary.json'), JSON.stringify(summary, null, 2));
        log(`OpenRouter says this key spent $${reconciled.toFixed(6)} in total (the runner counted $${spent.toFixed(6)}).`);
        // Counting rounds each run to a millionth of a dollar, so allow a hair of rounding (1% or 0.01 cent).
        if (reconciled > spent + Math.max(1e-4, spent * 0.01)) log(`WARNING: the key spent MORE than the runner counted by $${(reconciled - spent).toFixed(6)}. Do not widen the run until that is understood.`);
      }
    } catch (e) { log(`Could not reconcile with OpenRouter: ${redact(e.message, secrets)}`); }
  }
  log(`Done. ${done.length} runs, $${spent.toFixed(4)} spent of the $${opts.maxSpend} cap. Score with: node score.mjs --results ${resultsRoot}`);
  return { spent, done, resultsRoot, reconciled };
}

export function parseArgs(argv) {
  const o = { maxSpend: undefined };
  const bool = new Set(['--execute', '--allow-public-sandbox', '--keep-prs', '--skip-key-limit-check']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (bool.has(a)) o[k] = true; else o[k] = argv[++i];
    if (!bool.has(a) && o[k] === undefined) throw new Error(`${a} needs a value`);
  }
  for (const k of ['models', 'passes', 'cases']) if (o[k]) o[k] = o[k].split(',').map((s) => s.trim()).filter(Boolean);
  if (o.runs) o.runs = Number(o.runs);
  o.maxSpend = Number(o.maxSpend ?? 5);
  if (!(o.maxSpend > 0)) throw new Error('--max-spend must be a positive number');
  return o;
}

export async function main(argv, { env = process.env, deps = defaultDeps(), log = console.log } = {}) {
  const opts = parseArgs(argv);
  const cfg = loadConfig();
  const runs = buildPlan(cfg, loadCases(path.join(HERE, 'cases')), opts);
  if (!runs.length) throw new Error('Nothing to run: check --models, --passes and --cases.');
  printPlan(cfg, runs, opts, log);
  if (!opts.execute) return { executed: false, runs };
  if (!opts.sandbox) throw new Error('--execute needs --sandbox owner/repo');
  const res = await execute({ cfg, runs, opts, env, deps, log });
  return { executed: true, ...res };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
}
