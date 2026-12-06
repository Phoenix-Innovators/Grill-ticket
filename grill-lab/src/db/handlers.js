// DB-02: Forge entry points. Wire these keys in manifest.yml (see manifest-snippet.yml).

import { migrationRunner } from '@forge/sql';
import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { buildRunner, runMigrations } from './runner.js';

const queue = new Queue({ key: 'schema-migration-queue' });

// Enqueue all migrations once, at module load.
const runner = buildRunner(migrationRunner);

// Install, major upgrade, and the hourly check all just enqueue work,
// so only the consumer ever runs DDL (avoids concurrent migration runs).
export const enqueueMigration = async () => {
  await queue.push({ body: { reason: 'install-or-upgrade' } });
};

// Minor/patch deploys do not fire avi:forge:upgraded:app, so an hourly
// scheduled trigger makes sure new migrations reach every installation.
export const scheduledMigrationCheck = async () => {
  await queue.push({ body: { reason: 'scheduled-check' } });
};

// Async consumer: up to 900s, retried by the platform if it throws.
export const runMigrationConsumer = async () =>
  runMigrations({ runner, store: kvs });
