import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import sql from '@forge/sql';
import { EXPECTED_MIGRATION_NAMES, MIGRATIONS } from '../src/db/migrations.js';
import * as sessionStore from '../src/db/sessionStore.js';
import * as draftStore from '../src/db/draftStore.js';
import * as jobStore from '../src/db/jobStore.js';
import * as sourceStore from '../src/db/sourceStore.js';
import { checkSessionOwnership } from '../src/permissions/sessionOwnership.mjs';

const originalPrepare = sql.prepare;

afterEach(() => {
  sql.prepare = originalPrepare;
});

const readyDeps = () => ({
  migrationRunner: {
    list: async () => EXPECTED_MIGRATION_NAMES.map((name) => ({ name })),
  },
  store: { get: async () => null },
});

const sessionRow = (overrides = {}) => ({
  session_id: 'session-1',
  site_id: 'site-1',
  ticket_key: 'PI-1',
  owner_account_id: 'alice',
  status: 'active',
  current_question_id: 'q1',
  clarity_json: '{}',
  version: '1',
  deleted_at: null,
  expires_at: null,
  ...overrides,
});

// Replaces the Forge SQL prepare function with a recorder so tests can inspect
// the exact SQL and bound parameters used for private data.
const recordSql = async (responses, run) => {
  const calls = [];
  let index = 0;
  sql.prepare = (query) => {
    const call = { query, params: [] };
    calls.push(call);
    return {
      bindParams(...params) {
        call.params = params;
        return this;
      },
      async execute() {
        const next = responses[index] ?? { rows: [] };
        index += 1;
        return typeof next === 'function' ? next(call) : next;
      },
    };
  };
  await run(calls);
  return calls;
};

test('session reads are scoped by site, ticket and owner and exclude expired or deleted rows', async () => {
  let saved;
  await recordSql(
    [
      { rows: [sessionRow()] },
      { rows: [] },
    ],
    async (calls) => {
      saved = await sessionStore.getSessionById({
        sessionId: 'session-1',
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps());

      const read = calls.find((call) => call.query.includes('FROM grill_sessions'));
      assert.ok(read);
      assert.match(read.query, /session_id = \?/);
      assert.match(read.query, /site_id = \?/);
      assert.match(read.query, /ticket_key = \?/);
      assert.match(read.query, /owner_account_id = \?/);
      assert.match(read.query, /deleted_at IS NULL/);
      assert.match(read.query, /expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP\(3\)/);
      assert.deepEqual(read.params, ['session-1', 'site-1', 'PI-1', 'alice']);
    },
  );

  assert.equal(saved.id, 'session-1');
  assert.equal(saved.deletedAt, null);
  assert.equal(saved.expiresAt, null);

  const calls = await recordSql([], async () => {
    await assert.rejects(
      sessionStore.getSessionById({ sessionId: 'session-1' }, readyDeps()),
      (err) => err.code === 'NOT_FOUND',
    );
  });
  assert.equal(calls.length, 0);
});

test('mocked SQL store session can be validated by ownership with SQL UTC DATETIME expiry', async () => {
  let saved;
  await recordSql(
    [
      { rows: [sessionRow({ expires_at: '2099-01-01 00:00:00.000' })] },
      { rows: [] },
    ],
    async () => {
      saved = await sessionStore.getSessionById({
        sessionId: 'session-1',
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps());
    },
  );

  assert.equal(saved.expiresAt, '2099-01-01 00:00:00.000');
  assert.deepEqual(
    checkSessionOwnership(saved, { accountId: 'alice', siteId: 'site-1', ticketKey: 'PI-1' }),
    { ok: true, data: { isOwner: true } },
  );
});

test('mocked SQL store session with missing expiry fails closed in ownership validation', async () => {
  const row = sessionRow();
  delete row.expires_at;

  let saved;
  await recordSql(
    [
      { rows: [row] },
      { rows: [] },
    ],
    async () => {
      saved = await sessionStore.getSessionById({
        sessionId: 'session-1',
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps());
    },
  );

  assert.equal(saved.expiresAt, undefined);
  assert.equal(
    checkSessionOwnership(saved, { accountId: 'alice', siteId: 'site-1', ticketKey: 'PI-1' }).ok,
    false,
  );
});

test('session updates are scoped by identity, lifecycle and expected version', async () => {
  await recordSql(
    [
      { rows: [sessionRow()] },
      { rows: [] },
      { rows: { affectedRows: 1 } },
      { rows: [sessionRow({ version: '2' })] },
      { rows: [] },
    ],
    async (calls) => {
      await sessionStore.updateSessionWithVersion({
        sessionId: 'session-1',
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
        expectedVersion: 1,
        status: 'paused',
        currentQuestionId: 'q1',
        clarity: {},
        questions: [],
      }, readyDeps());

      const update = calls.find((call) => call.query.includes('UPDATE grill_sessions'));
      assert.ok(update);
      assert.match(update.query, /deleted_at IS NULL/);
      assert.match(update.query, /expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP\(3\)/);
      assert.match(update.query, /version = \?/);
      assert.deepEqual(update.params, [
        'paused',
        'q1',
        '{}',
        2,
        'session-1',
        'site-1',
        'PI-1',
        'alice',
        1,
      ]);
    },
  );
});

test('draft reads are scoped by identity, session, lifecycle and expiry', async () => {
  await recordSql(
    [{ rows: [{
      draft_id: 'draft-1',
      session_id: 'session-1',
      ticket_key: 'PI-1',
      version: '1',
      criteria_json: '[]',
      open_decisions_json: '[]',
    }] }],
    async (calls) => {
      const draft = await draftStore.getLatestDraft({
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
        sessionId: 'session-1',
      }, readyDeps());

      assert.equal(draft.draftId, 'draft-1');
      assert.equal(calls.length, 1);
      assert.match(calls[0].query, /deleted_at IS NULL/);
      assert.match(calls[0].query, /expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP\(3\)/);
      assert.deepEqual(calls[0].params, ['site-1', 'PI-1', 'alice', 'session-1']);
    },
  );
});

test('job reads are scoped by identity and derive the parent session from stored input', async () => {
  await recordSql(
    [{ rows: [{
      job_id: 'job-1',
      state: 'succeeded',
      result_ref_json: '{"type":"question"}',
      input_ref_json: '{"sessionId":"session-1"}',
      running_seconds: '0',
      age_seconds: '1',
    }] }],
    async (calls) => {
      const job = await jobStore.getJob({
        jobId: 'job-1',
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps());

      assert.equal(job.sessionId, 'session-1');
      assert.match(calls[0].query, /input_ref_json/);
      assert.match(calls[0].query, /deleted_at IS NULL/);
      assert.match(calls[0].query, /expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP\(3\)/);
      assert.deepEqual(calls[0].params, ['job-1', 'site-1', 'PI-1', 'alice']);
    },
  );
});

test('unlinked jobs are treated as missing and no write is attempted', async () => {
  await recordSql(
    [{ rows: [{
      job_id: 'job-1',
      state: 'succeeded',
      result_ref_json: null,
      input_ref_json: '{}',
      running_seconds: '0',
      age_seconds: '1',
    }] }],
    async (calls) => {
      await assert.rejects(
        jobStore.getJob({
          jobId: 'job-1',
          siteId: 'site-1',
          ticketKey: 'PI-1',
          ownerAccountId: 'alice',
        }, readyDeps()),
        (err) => err.code === 'NOT_FOUND',
      );
      assert.equal(calls.some((call) => call.query.startsWith('UPDATE')), false);
    },
  );
});

test('persisted source associations are read only for the caller and ticket', async () => {
  await recordSql(
    [{ rows: [{ source_id: 'jira-123', source_type: 'jira' }] }],
    async (calls) => {
      const sources = await sourceStore.listAssociatedSourceIds({
        siteId: 'site-1',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps());

      assert.deepEqual(sources, [{ id: 'jira-123', type: 'jira' }]);
      assert.match(calls[0].query, /FROM source_records/);
      assert.match(calls[0].query, /deleted_at IS NULL/);
      assert.match(calls[0].query, /LIMIT 1001/);
      assert.deepEqual(calls[0].params, ['site-1', 'PI-1', 'alice']);
    },
  );
});

test('schema defines the lifecycle columns used by the private data queries', () => {
  const sqlFor = (name) => MIGRATIONS.find((migration) => migration.name === name)?.sql ?? '';

  assert.match(sqlFor('v003_create_grill_sessions'), /expires_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v003_create_grill_sessions'), /deleted_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v005_create_criteria_drafts'), /expires_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v005_create_criteria_drafts'), /deleted_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v008_create_source_records'), /source_id VARCHAR\(255\) NOT NULL/);
  assert.match(sqlFor('v008_create_source_records'), /deleted_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v009_create_jobs'), /input_ref_json JSON NOT NULL/);
  assert.match(sqlFor('v009_create_jobs'), /expires_at DATETIME\(3\) NULL/);
  assert.match(sqlFor('v009_create_jobs'), /deleted_at DATETIME\(3\) NULL/);
  assert.equal(EXPECTED_MIGRATION_NAMES.includes('v013_create_deletion_markers'), true);
});

test('source reads reject invalid identity scope instead of returning an empty list', async () => {
  await recordSql([], async (calls) => {
    await assert.rejects(
      sourceStore.listAssociatedSourceIds({
        siteId: '',
        ticketKey: 'PI-1',
        ownerAccountId: 'alice',
      }, readyDeps()),
      (err) => err.code === 'ACCESS_DENIED',
    );
    assert.equal(calls.length, 0);
  });
});

test('source reads reject malformed source records without dropping them', async () => {
  await recordSql(
    [{ rows: [{ source_id: 123, source_type: 'jira' }] }],
    async () => {
      await assert.rejects(
        sourceStore.listAssociatedSourceIds({
          siteId: 'site-1',
          ticketKey: 'PI-1',
          ownerAccountId: 'alice',
        }, readyDeps()),
        (err) => err.code === 'ACCESS_DENIED',
      );
    },
  );
});

test('source reads fail closed when results may be truncated', async () => {
  const rows = Array.from({ length: 1001 }, (_, index) => ({
    source_id: `jira-${index}`,
    source_type: 'jira_issue',
  }));
  await recordSql(
    [{ rows }],
    async () => {
      await assert.rejects(
        sourceStore.listAssociatedSourceIds({
          siteId: 'site-1',
          ticketKey: 'PI-1',
          ownerAccountId: 'alice',
        }, readyDeps()),
        (err) => err.code === 'ACCESS_DENIED',
      );
    },
  );
});
