// AI review gate. Runs from the DEFAULT branch in a pull_request_target workflow, so the
// pull request author cannot change it. It never checks out or runs pull request code.
//
// It turns PR-Agent's output into ONE commit status (`ai-review`) on the exact head commit:
//   success  = review completed with nothing blocking, OR an explicit written policy exemption
//   failure  = review completed and found blocking problems
//   error    = review failed, was skipped, was truncated, was invalid, or did not cover the change
//   pending  = review is running, or the PR is a draft
// Only `success` lets a merge through. A new commit has no status until it is reviewed, so an
// older commit's result can never satisfy the check for a newer one.
//
// Commands (inputs come from the environment GitHub Actions provides):
//   node gate.mjs plan      decide what to do; post pending/final status; write step outputs
//   node gate.mjs env       write PR-Agent host settings to $GITHUB_ENV (from config + instructions)
//   node gate.mjs verdict   read PR-Agent's JSON file, decide, post the final status
//   node gate.mjs fail      post an error status (used when any earlier step failed)
//
// PR-Agent's `--json-output` shape was checked against v0.51.0 source by two independent reviews:
//   { review: {key_issues_to_review[], security_concerns, risk_level}, usage: {...},
//     coverage: {files_not_reviewed[], files_partially_reviewed[], total_chunks, failed_chunks} }
// It has NOT yet been seen from a real run. The first dry run must confirm it. Anything the gate
// cannot read is an error (fail closed), never a pass.
//
// Known limit: anyone with write access can post a commit status with this name. This gate protects
// against mistakes, outside contributors and bots, not against a malicious maintainer.

import { readFileSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_DESCRIPTION = 140; // GitHub's limit for a status description.

// ---------- pure decision logic (unit tested in gate.test.mjs) ----------

/** Turn a simple glob (`*`, `**`, `?`) into a RegExp that must match the whole path. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i += 1;
        if (glob[i + 1] === '/') i += 1;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

export function isIgnored(path, globs = []) {
  return globs.some((g) => globToRegExp(g).test(path));
}

/**
 * PR-Agent's own rule for "extension": the last dot-separated part of the WHOLE path, lower case.
 * So `a/Readme.MD` -> `md`, `.gitignore` -> `gitignore`, and a file named just `lock` -> `lock`.
 */
export function extensionOf(path) {
  return String(path).split('.').pop().toLowerCase();
}

/** Files PR-Agent drops without listing them as unreviewed (see config.json notReviewable*). */
export function skippedByPrAgent(path, config) {
  const name = String(path).replace(/\\/g, '/').split('/').pop();
  if (config.notReviewableBasenames.includes(name)) return true;
  const lower = String(path).toLowerCase();
  if (config.notReviewableSuffixes.some((suffix) => lower.endsWith(suffix))) return true;
  return config.notReviewableExtensions.includes(extensionOf(path));
}

const clip = (text) => (text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text);
const result = (state, description, extra = {}) => ({ state, description: clip(description), ...extra });

const CHANGED_LINES = /^[+-](?![+-]{2} )/; // added or removed lines of a unified-diff patch, not the file headers
// `"name": "1.2.3",` or `"name": "^1.2.3"`: a plain version number, nothing else. Keys that are not dependencies are refused.
const VERSION_LINE = /^[+-]\s*"([^"]+)":\s*"[~^]?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?",?\s*$/;
const NOT_A_DEPENDENCY = new Set(['version', 'name', 'scripts', 'main', 'type', 'license', 'engines', 'bin']);
const NPM_RESOLVED = /"resolved":\s*"https:\/\/registry\.npmjs\.org\//;

/**
 * True only when a Dependabot change to package files is a plain version bump:
 * package.json changes nothing except existing dependency versions, and every `resolved`
 * address in the lockfile points at the npm registry. A missing patch cannot be verified, so it fails.
 */
export function isPlainDependencyBump(files, config) {
  for (const f of files) {
    if (f.status !== 'modified' || f.previous_filename || typeof f.patch !== 'string') return false;
    const lines = f.patch.split('\n').filter((l) => CHANGED_LINES.test(l));
    if (f.filename.endsWith('package.json')) {
      const added = new Set();
      const removed = new Set();
      for (const line of lines) {
        const m = VERSION_LINE.exec(line);
        if (!m || NOT_A_DEPENDENCY.has(m[1])) return false; // scripts, new keys, git/file/url dependencies, anything else
        (line[0] === '+' ? added : removed).add(m[1]);
      }
      if (added.size === 0 || added.size !== removed.size || [...added].some((n) => !removed.has(n))) return false;
    } else {
      for (const line of lines) {
        if (line[0] !== '+') continue;
        if (/"resolved"/.test(line) && !NPM_RESOLVED.test(line)) return false;
        if (/"hasInstallScript":\s*true/.test(line)) return false; // a new package that runs code on install gets a normal review
      }
    }
  }
  return files.length > 0 && files.every((f) => config.dependabotPolicyFiles.includes(f.filename));
}

/**
 * Decide what to do BEFORE spending anything on the model.
 *   pr: live pull request; files: GitHub's changed files; commits: the PR's commits;
 *   headPrs: pull requests that share the same head commit.
 * Returns {mode: 'review'} to continue, or {mode: 'final', state, description} to stop.
 */
export function planPullRequest({ pr, files, commits = [], headPrs = [], config }) {
  const sameRepo = pr.head?.repo?.full_name && pr.head.repo.full_name === pr.base?.repo?.full_name;
  if (!sameRepo) {
    return { mode: 'final', ...result('error', 'AI review not run: pull request from a fork. A maintainer must push the branch to this repo.') };
  }
  if (pr.draft) {
    return { mode: 'final', ...result('pending', 'Draft: the AI review runs when the pull request is marked ready.') };
  }
  if (headPrs.filter((p) => p.state === 'open').length > 1) {
    return { mode: 'final', ...result('error', 'Two open pull requests share this commit, so one status cannot cover both. Close one or push a new commit.') };
  }

  // Written policy, not a silent skip: a verified Dependabot version bump to package files only.
  // Install, lint, audit and dependency review still run on these.
  const commitsVerified = commits.length > 0 && commits.length === pr.commits
    && commits.every((c) => c.author?.login === config.dependabotLogin && c.commit?.verification?.verified === true);
  if (pr.user?.login === config.dependabotLogin && commitsVerified && isPlainDependencyBump(files, config)) {
    return { mode: 'final', ...result('success', 'Not AI-reviewed by policy: verified Dependabot version bump. Other checks still apply.') };
  }

  // Files PR-Agent will really look at: not deleted, not ignored, not a type it silently skips.
  const reviewable = files.filter((f) => f.status !== 'removed'
    && !isIgnored(f.filename, config.ignoredPaths)
    && !skippedByPrAgent(f.filename, config));
  // Docs alone are not worth a paid review, so they count as "nothing for the AI" by policy.
  const docs = new Set(config.docsExtensions);
  const needsAi = reviewable.filter((f) => !docs.has(extensionOf(f.filename)));
  if (needsAi.length === 0) {
    if (config.allowNothingToReview) {
      return { mode: 'final', ...result('success', 'Nothing for the AI to review (only deleted, docs or generated files). Other checks still apply.') };
    }
    return { mode: 'final', ...result('error', 'Nothing the AI can review in this pull request, and the policy does not allow skipping it.') };
  }

  const lines = reviewable.reduce((n, f) => n + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  if (lines > config.maxChangedLines) {
    return { mode: 'final', ...result('error', `Too large for a complete AI review (${lines} changed lines, limit ${config.maxChangedLines}). Split the pull request.`) };
  }
  const noDiff = reviewable.filter((f) => !f.patch && (f.additions ?? 0) + (f.deletions ?? 0) > 0);
  if (noDiff.length > 0) {
    return { mode: 'final', ...result('error', `GitHub did not provide the diff for ${noDiff.length} file(s), so they cannot be reviewed.`) };
  }
  return { mode: 'review' };
}

/** A confidence number, or null when missing or malformed (null is treated as blocking). */
function confidenceOf(finding) {
  const c = finding?.confidence;
  if (typeof c === 'number') return Number.isFinite(c) ? c : null;
  if (typeof c === 'string' && c.trim() !== '' && Number.isFinite(Number(c))) return Number(c);
  return null;
}

/**
 * Decide the final status from PR-Agent's parsed JSON. Fails closed: anything that is not a
 * complete, well-formed review is an `error`, never a `success`.
 * `settledFiles` are files PR-Agent lists as not reviewed although there is nothing to review in
 * them (deleted files, and the old name of a renamed file).
 */
export function decideReview({ review, config, settledFiles = [] }) {
  const fail = (why) => result('error', `AI review incomplete: ${why}. Merge stays blocked until a valid review succeeds.`, { blocking: [] });
  if (!review || typeof review !== 'object' || Array.isArray(review)) return fail('output missing or not valid JSON');

  const body = review.review && typeof review.review === 'object' ? review.review : review;
  // PR-Agent itself reads a missing or null findings list as "no findings".
  const findings = body.key_issues_to_review ?? [];
  if (!Array.isArray(findings)) return fail('key_issues_to_review is not a list');
  // PR-Agent treats missing/empty and "no", "none", "false" as "no security concern".
  // An unquoted YAML `No` or `false` becomes the boolean false; PR-Agent treats any falsy value as "no".
  const rawSecurity = body.security_concerns ?? '';
  const security = rawSecurity === false || rawSecurity === 0 ? '' : rawSecurity;
  if (typeof security !== 'string') return fail('security_concerns is not text');
  // YAML block scalars can leave a trailing newline ("low\n"), and models vary the case.
  const risk = typeof body.risk_level === 'string' ? body.risk_level.trim().toLowerCase() : body.risk_level;
  if (!['low', 'medium', 'high'].includes(risk)) return fail('no risk_level');

  const cov = review.coverage ?? body.coverage;
  if (!cov || !Array.isArray(cov.files_not_reviewed) || !Array.isArray(cov.files_partially_reviewed) || !Number.isInteger(cov.failed_chunks)) {
    return fail('coverage was not reported');
  }
  const settled = new Set(settledFiles);
  const relevant = (f) => !isIgnored(String(f), config.ignoredPaths) && !settled.has(String(f));
  const notReviewed = cov.files_not_reviewed.filter(relevant);
  const partial = cov.files_partially_reviewed.filter(relevant);
  if (notReviewed.length > 0 || partial.length > 0 || cov.failed_chunks > 0) {
    return fail(`${notReviewed.length + partial.length} file(s) not fully reviewed, ${cov.failed_chunks} failed chunk(s)`);
  }

  // A finding with no usable confidence is treated as blocking (fail closed).
  const blockingFindings = findings.filter((f) => {
    const c = confidenceOf(f);
    return c === null || c >= config.blockConfidence;
  });
  const reasons = [];
  if (blockingFindings.length > 0) reasons.push(`${blockingFindings.length} blocking finding(s)`);
  if (!['', 'no', 'none', 'false'].includes(security.trim().toLowerCase())) reasons.push('security concern');
  if (risk === 'high') reasons.push('high risk');

  const advisory = findings.length - blockingFindings.length;
  if (reasons.length > 0) {
    return result('failure', `AI review found blocking problems: ${reasons.join(', ')}. See the review comments.`, { blocking: reasons });
  }
  return result('success', `AI review complete, no blocking findings${advisory > 0 ? ` (${advisory} advisory)` : ''}.`, { blocking: [] });
}

/** Names PR-Agent may list as unreviewed although nothing needs review: deleted files and old rename names. */
export function settledFilesFrom(files) {
  const names = [];
  for (const f of files) {
    if (f.status === 'removed') names.push(f.filename);
    if (f.previous_filename) names.push(f.previous_filename);
  }
  return names;
}

/** PR-Agent settings from the trusted config and instructions. Names use PR-Agent's double underscore form. */
export function buildPragentSettings(config, instructions) {
  return {
    CONFIG__MODEL: config.model,
    CONFIG__FALLBACK_MODELS: '[]', // no silent switch to another (possibly pricier) model
    CONFIG__USE_REPO_SETTINGS_FILE: 'false', // never read .pr_agent.toml from the repository
    CONFIG__USE_GLOBAL_SETTINGS_FILE: 'false',
    CONFIG__REPO_CONTEXT_FILES: '[]', // no repository files as extra prompt context
    CONFIG__IGNORE_PR_TITLE: '[]', // a title such as "[Auto] ..." must not skip the review
    IGNORE__GLOB: '[]', // PR-Agent skips vendor/** by default and does not report it
    CONFIG__REASONING_EFFORT: config.reasoningEffort,
    CONFIG__MAX_MODEL_TOKENS: String(config.maxModelTokens),
    CONFIG__CUSTOM_MODEL_MAX_TOKENS: String(config.customModelMaxTokens),
    CONFIG__AI_TIMEOUT: '120',
    CONFIG__PROPAGATE_COMMAND_ERRORS: 'true', // a partial review is an error, not a quiet success
    PR_REVIEWER__EXTRA_INSTRUCTIONS: instructions,
    PR_REVIEWER__NUM_MAX_FINDINGS: String(config.numMaxFindings),
    PR_REVIEWER__MIN_FINDING_CONFIDENCE: String(config.minReportConfidence),
    PR_REVIEWER__REQUIRE_SECURITY_REVIEW: 'true',
    PR_REVIEWER__REQUIRE_RISK_ASSESSMENT: 'true',
    PR_REVIEWER__REQUIRE_TESTS_REVIEW: 'false',
    PR_REVIEWER__REQUIRE_ESTIMATE_EFFORT_TO_REVIEW: 'false',
    PR_REVIEWER__REQUIRE_TICKET_ANALYSIS_REVIEW: 'false',
    PR_REVIEWER__ENABLE_REVIEW_LABELS_SECURITY: 'false',
    PR_REVIEWER__ENABLE_REVIEW_LABELS_EFFORT: 'false',
    PR_REVIEWER__ENABLE_REVIEW_COVERAGE_FOOTER: 'true',
    PR_REVIEWER__FINAL_UPDATE_MESSAGE: 'false',
  };
}

// ---------- GitHub plumbing (not unit tested; exercised by the dry run) ----------

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

async function gh(path, init = {}) {
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${requireEnv('GITHUB_TOKEN')}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok) throw new Error(`GitHub API ${init.method || 'GET'} ${path} failed with ${response.status}`);
  return response.status === 204 ? null : response.json();
}

/** All pages of a list endpoint. Stops with an error at the cap rather than silently truncating. */
async function listAll(path, cap) {
  const items = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= Math.ceil(cap / 100); page += 1) {
    const batch = await gh(`${path}${sep}per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  throw new Error(`More than ${cap} entries for ${path.split('?')[0]}; cannot be fully reviewed`);
}

async function postStatus(repo, sha, config, { state, description }) {
  const run = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  if (process.env.AI_REVIEW_DRY_RUN === '1') {
    console.log(`[dry run] status ${config.statusContext} on ${sha.slice(0, 7)}: ${state} - ${description}`);
    return;
  }
  await gh(`/repos/${repo}/statuses/${sha}`, {
    method: 'POST',
    body: JSON.stringify({ state, context: config.statusContext, description: clip(description), target_url: run }),
  });
}

function setOutput(name, value) {
  appendFileSync(requireEnv('GITHUB_OUTPUT'), `${name}=${value}\n`);
}

const loadConfig = () => JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8'));

async function main() {
  const command = process.argv[2];
  const config = loadConfig();
  const repo = requireEnv('GITHUB_REPOSITORY');
  const event = JSON.parse(readFileSync(requireEnv('GITHUB_EVENT_PATH'), 'utf8'));
  const number = event.pull_request?.number;
  const eventSha = event.pull_request?.head?.sha;
  if (!number || !/^[0-9a-f]{40}$/.test(eventSha || '')) throw new Error('Not a pull request event');

  if (command === 'plan') {
    // A title edit is not a reason to review again. Only a changed base branch is.
    if (event.action === 'edited' && !event.changes?.base) {
      console.log('Edit did not change the base branch; nothing to do.');
      setOutput('mode', 'stale');
      return;
    }
    // Use the live PR, not the event payload, so a re-run cannot review an outdated commit.
    const pr = await gh(`/repos/${repo}/pulls/${number}`);
    if (pr.head.sha !== eventSha) {
      console.log('A newer commit exists; this run is out of date and will not post a status.');
      setOutput('mode', 'stale');
      return;
    }
    const files = await listAll(`/repos/${repo}/pulls/${number}/files`, 3000);
    const commits = pr.commits <= 250 ? await listAll(`/repos/${repo}/pulls/${number}/commits`, 250) : [];
    const headPrs = await gh(`/repos/${repo}/commits/${eventSha}/pulls`);
    const plan = planPullRequest({ pr, files, commits, headPrs, config });
    setOutput('mode', plan.mode);
    setOutput('head_sha', eventSha);
    if (plan.mode === 'final') await postStatus(repo, eventSha, config, plan);
    else await postStatus(repo, eventSha, config, { state: 'pending', description: 'AI review is running.' });
  } else if (command === 'env') {
    const instructions = readFileSync(join(HERE, 'instructions.md'), 'utf8').trim();
    for (const [name, value] of Object.entries(buildPragentSettings(config, instructions))) {
      const delimiter = `EOF_${randomBytes(12).toString('hex')}`;
      appendFileSync(requireEnv('GITHUB_ENV'), `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    }
  } else if (command === 'verdict') {
    let review = null;
    try {
      review = JSON.parse(readFileSync(requireEnv('AI_REVIEW_JSON'), 'utf8'));
    } catch {
      review = null; // missing or unparsable file -> decideReview returns an error status
    }
    // The review must belong to the commit the status is posted on.
    const pr = await gh(`/repos/${repo}/pulls/${number}`);
    if (pr.head.sha !== eventSha) {
      console.log('The pull request has a newer commit; this result is not posted. The newer commit gets its own review.');
      return;
    }
    const files = await listAll(`/repos/${repo}/pulls/${number}/files`, 3000);
    const outcome = decideReview({ review, config, settledFiles: settledFilesFrom(files) });
    await postStatus(repo, eventSha, config, outcome);
    console.log(`${outcome.state}: ${outcome.description}`);
  } else if (command === 'fail') {
    await postStatus(repo, eventSha, config, { state: 'error', description: 'AI review did not complete (provider error, timeout or cancelled run). Merge stays blocked until a review succeeds.' });
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message); // never print the token or response bodies
    process.exit(1);
  });
}
