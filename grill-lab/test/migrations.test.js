// Run with: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIGRATIONS } from '../src/db/migrations.js';
import { buildRunner, runMigrations, STATUS_KEY } from '../src/db/runner.js';
import { getSchemaStatus, ensureSchemaReady, SchemaNotReadyError, READY_REUSE_MS } from '../src/db/status.js';

// Fake Forge SQL migrationRunner. Like the real one (per Atlassian's docs), the
// enqueued list stays on the runner and run() can be called again to retry.
// `db` is one installation's database; a new deploy = a new runner, same db.
function newDb() { return { applied: [] }; }

function fakeRunner(db, { failTimes = 0, failOn = null } = {}) {
  const queued = [];
  let failuresLeft = failTimes;
  const runner = {
    enqueue(name, sql) { queued.push({ name, sql }); return runner; },
    async run() {
      const done = [];
      for (const op of queued) {
        if (db.applied.some((a) => a.name === op.name)) continue; // once per installation
        if (failuresLeft > 0 && (!failOn || failOn === op.name)) {
          failuresLeft -= 1;
          throw new Error(`DDL failed at ${op.name}`);
        }
        db.applied.push({ name: op.name, migratedAt: new Date() });
        done.push(op.name);
      }
      return done;
    },
    async list() { return [...db.applied]; },
  };
  return runner;
}

function fakeStore() {
  const data = new Map();
  return { data, async get(k) { return data.get(k); }, async set(k, v) { data.set(k, v); } };
}

const fast = { retryWindowMs: 50, backoffMs: 1, wait: async () => {}, log: {} };
const names = (list) => list.map((m) => m.name);

test('fresh install applies every migration once and records success', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db));
  const result = await runMigrations({ runner, store, ...fast });
  assert.deepEqual(result, names(MIGRATIONS));
  assert.deepEqual(names(db.applied), names(MIGRATIONS));
  assert.equal(store.data.get(STATUS_KEY).ok, true);
});

test('repeated runs and redelivered events do not duplicate migrations', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db));
  await runMigrations({ runner, store, ...fast });
  const second = await runMigrations({ runner, store, ...fast });
  assert.deepEqual(second, []);
  assert.equal(db.applied.length, MIGRATIONS.length);
});

test('upgrade applies only the new migration and keeps existing ones', async () => {
  const db = newDb();
  const store = fakeStore();
  await runMigrations({ runner: buildRunner(fakeRunner(db)), store, ...fast });

  const next = [...MIGRATIONS, { name: 'v999_add_column', sql: 'ALTER TABLE t ADD COLUMN IF NOT EXISTS c INT' }];
  const result = await runMigrations({ runner: buildRunner(fakeRunner(db), next), store, ...fast });
  assert.deepEqual(result, ['v999_add_column']);
  assert.deepEqual(names(db.applied), names(next));
});

test('partial failure is retried and finishes without duplicates', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db, { failTimes: 1, failOn: MIGRATIONS[1].name }));
  await runMigrations({ runner, store, ...fast });
  assert.deepEqual(names(db.applied), names(MIGRATIONS));
  assert.equal(store.data.get(STATUS_KEY).attempts, 2);
});

test('persistent failure is recorded and rethrown for platform retry', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db, { failTimes: Infinity }));
  let t = 0;
  await assert.rejects(
    runMigrations({ runner, store, ...fast, now: () => (t += 10) }),
    /^Error: Schema migration failed\.$/,
  );
  const status = store.data.get(STATUS_KEY);
  assert.equal(status.ok, false);
  assert.equal(status.error, 'Schema migration failed.');
});

test('saves are blocked while migrations are pending, allowed once ready', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db));
  const deps = { migrationRunner: runner, store };

  assert.equal((await getSchemaStatus(deps)).ready, false);
  await assert.rejects(ensureSchemaReady(deps), SchemaNotReadyError);

  await runMigrations({ runner, store, ...fast });
  const after = await ensureSchemaReady(deps);
  assert.equal(after.ready, true);
  assert.deepEqual(after.pending, []);
});

test('operator logs distinguish migrations from no-ops without exposing diagnostics', async () => {
  const lines = [];
  const capture = (...args) => lines.push(args.join(' '));
  const log = { info: capture, warn: capture };
  const runner = buildRunner(fakeRunner(newDb(), { failTimes: 1 }));
  const deps = { ...fast, log, runner, store: fakeStore() };
  await runMigrations(deps);
  await runMigrations(deps);
  await runMigrations({ ...deps, runner: { run: async () => ['PRIVATE'] } });
  assert.deepEqual(lines, [
    'Schema migration attempt 1 failed.',
    'Schema migrations applied: ' + names(MIGRATIONS).join(', '),
    'Schema migrations applied: none',
    'Schema migrations applied: [unrecognized]',
  ]);
});

// The schema check uses Forge SQL's DDL endpoint (25 requests a minute per install), so a "ready"
// result is reused for a few minutes; "not ready" never is.
test('a ready schema is checked once, then reused until READY_REUSE_MS has passed', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db));
  await runMigrations({ runner, store, ...fast });
  let lists = 0;
  const counted = { list: async () => { lists += 1; return runner.list(); } };
  let t = 1000;
  const deps = { migrationRunner: counted, store, now: () => t };

  for (let i = 0; i < 50; i += 1) assert.equal((await ensureSchemaReady(deps)).ready, true);
  assert.equal(lists, 1, '50 checks inside the window make one DDL request');

  t += READY_REUSE_MS;
  await ensureSchemaReady(deps);
  assert.equal(lists, 2, 'after the window the schema is checked again');
});

test('a schema that is not ready is never reused: every check asks again', async () => {
  const db = newDb();
  const store = fakeStore();
  const runner = buildRunner(fakeRunner(db));
  let lists = 0;
  const counted = { list: async () => { lists += 1; return runner.list(); } };
  const deps = { migrationRunner: counted, store, now: () => 1000 };

  await assert.rejects(ensureSchemaReady(deps), SchemaNotReadyError);
  await assert.rejects(ensureSchemaReady(deps), SchemaNotReadyError);
  assert.equal(lists, 2);

  await runMigrations({ runner, store, ...fast });
  assert.equal((await ensureSchemaReady(deps)).ready, true, 'once migrated, the next check sees it straight away');
});
