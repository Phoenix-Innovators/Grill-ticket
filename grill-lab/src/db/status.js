// DB-02: lets the app detect pending or failed schema and refuse to save.

import { migrationRunner as defaultMigrationRunner } from '@forge/sql';
import { kvs as defaultStore } from '@forge/kvs';
import { EXPECTED_MIGRATION_NAMES } from './migrations.js';
import { STATUS_KEY } from './runner.js';

export class SchemaNotReadyError extends Error {
  constructor(status) {
    super(
      status.lastRun && status.lastRun.ok === false
        ? 'Saving is unavailable: the last schema update failed and will be retried.'
        : 'Saving is unavailable while the app finishes setting up. Please try again shortly.',
    );
    this.name = 'SchemaNotReadyError';
    this.status = status;
  }
}

/** Compare applied migrations against the expected list. */
// With no arguments it checks the real Forge SQL migrations and status record,
// which is how the session store calls it.
export async function getSchemaStatus({
  migrationRunner = defaultMigrationRunner,
  store = defaultStore,
  expected = EXPECTED_MIGRATION_NAMES,
} = {}) {
  const appliedEntries = await migrationRunner.list();
  const applied = new Set(appliedEntries.map((m) => m.name));
  const pending = expected.filter((name) => !applied.has(name));
  const lastRun = (await store.get(STATUS_KEY)) ?? null;
  return { ready: pending.length === 0, pending, lastRun };
}

/**
 * Call before any save. Throws instead of letting a save report success
 * against a missing or incompatible schema. Previously saved data is untouched.
 */
export async function ensureSchemaReady(deps) {
  const status = await getSchemaStatus(deps);
  if (!status.ready) throw new SchemaNotReadyError(status);
  return status;
}
