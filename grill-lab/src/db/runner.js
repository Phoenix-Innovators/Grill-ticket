// DB-02: applies pending migrations with retries and records the outcome.
// Dependencies are passed in so the logic can be tested without Forge.

import { MIGRATIONS, EXPECTED_MIGRATION_NAMES } from './migrations.js';
// Note: runMigrations takes an already-built runner (see buildRunner).

export const STATUS_KEY = 'schema-migration:last-run';

const RETRY_WINDOW_MS = 60_000; // Forge SQL allows ~25 DDL requests/minute per install
const BACKOFF_MS = 2_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Enqueue every migration, in order. Call this ONCE per module load
 * (Forge expects a single migrationRunner invocation per app); retries
 * then call run() again on the same runner.
 */
export function buildRunner(migrationRunner, migrations = MIGRATIONS) {
  return migrations.reduce(
    (runner, m) => runner.enqueue(m.name, m.sql),
    migrationRunner,
  );
}

/**
 * Run pending migrations, retrying inside a time window.
 * Records success or failure in `store` so the app and operators can see it.
 * Throws after the window so the async events API retries the event.
 */
export async function runMigrations({
  runner,
  store,
  retryWindowMs = RETRY_WINDOW_MS,
  backoffMs = BACKOFF_MS,
  now = () => Date.now(),
  wait = sleep,
  log = console,
}) {
  const deadline = now() + retryWindowMs;
  let attempts = 0;
  const failure = 'Schema migration failed.';

  while (now() < deadline) {
    attempts += 1;
    try {
      const applied = await runner.run();
      // Only names defined in this deployment are safe for logs and stored status.
      const names = applied.map(name => EXPECTED_MIGRATION_NAMES.includes(name) ? name : '[unrecognized]');
      await store.set(STATUS_KEY, {
        ok: true,
        attempts,
        applied: names,
        finishedAt: new Date(now()).toISOString(),
      });
      log.info?.('Schema migrations applied:', names.length ? names.join(', ') : 'none');
      return applied;
    } catch {
      log.warn?.(`Schema migration attempt ${attempts} failed.`);
      await wait(backoffMs);
    }
  }

  try {
    await store.set(STATUS_KEY, {
      ok: false,
      attempts,
      error: failure,
      finishedAt: new Date(now()).toISOString(),
    });
  } catch {
    // Storage failures must also reach Forge as a sanitized retry.
  }
  throw new Error(failure);
}
