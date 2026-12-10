// DB-02: ordered, append-only list of schema migrations.
//
// Rules:
// - Never edit or reorder an entry once it has shipped. Add a new one instead.
// - Names are stable IDs: vNNN_short_description. Forge SQL records each name
//   per installation and runs it only once.
// - Every statement must be safe to re-run (IF NOT EXISTS / IF EXISTS), so
//   retries after a partial failure do not break.
//
// v003+ create the tables from the DB-01 schema (docs/db/schema.md).
//
// Column conventions (keep composite index keys under TiDB's 3072-byte limit):
// - ids (uuid)              VARCHAR(36)
// - site_id / ticket_key    VARCHAR(64)
// - Atlassian account ids   VARCHAR(128)
// - enum-like strings       VARCHAR(32), validated by the app
// - JSON / TEXT columns     no DB default; the app always writes a value
// - timestamps              DATETIME(3), UTC
// - Forge SQL has no foreign keys: relationships are enforced by the app.
// - One statement per migration (Forge SQL runs a single query per call), so
//   indexes are declared inside each CREATE TABLE.

export const MIGRATIONS = [
  {
    name: 'v001_create_schema_meta',
    sql: `CREATE TABLE IF NOT EXISTS schema_meta (
      meta_key VARCHAR(64) PRIMARY KEY,
      meta_value VARCHAR(255) NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  },
  // Seed data must be idempotent too: insert-or-ignore, never a plain INSERT.
  {
    name: 'v002_seed_schema_meta',
    sql: `INSERT IGNORE INTO schema_meta (meta_key, meta_value)
      VALUES ('schema_owner', 'grill-lab')`,
  },
  {
    name: 'v003_create_grill_sessions',
    sql: `CREATE TABLE IF NOT EXISTS grill_sessions (
      session_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      current_question_id VARCHAR(36) NULL,
      clarity_json JSON NOT NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_activity_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      deleted_by VARCHAR(128) NULL,
      delete_reason VARCHAR(32) NULL,
      PRIMARY KEY (session_id),
      INDEX idx_sessions_owner_ticket (site_id, ticket_key, owner_account_id, status),
      INDEX idx_sessions_resume (site_id, owner_account_id, updated_at),
      INDEX idx_sessions_last_activity (last_activity_at),
      INDEX idx_sessions_expires (expires_at),
      INDEX idx_sessions_deleted (deleted_at)
    )`,
  },
  {
    name: 'v004_create_grill_session_questions',
    sql: `CREATE TABLE IF NOT EXISTS grill_session_questions (
      question_id VARCHAR(36) NOT NULL,
      session_id VARCHAR(36) NOT NULL,
      ordinal INT NOT NULL,
      question_text TEXT NOT NULL,
      why_text TEXT NULL,
      state VARCHAR(32) NOT NULL DEFAULT 'unanswered',
      answer_text TEXT NULL,
      answer_updated_at DATETIME(3) NULL,
      skipped_at DATETIME(3) NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (question_id),
      UNIQUE KEY uq_session_question (session_id, question_id),
      UNIQUE KEY uq_session_ordinal (session_id, ordinal),
      INDEX idx_questions_session_state (session_id, state, ordinal)
    )`,
  },
  {
    name: 'v005_create_criteria_drafts',
    sql: `CREATE TABLE IF NOT EXISTS criteria_drafts (
      draft_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      session_id VARCHAR(36) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      version INT NOT NULL DEFAULT 1,
      criteria_json JSON NOT NULL,
      open_decisions_json JSON NOT NULL,
      source_snapshot_json JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (draft_id),
      INDEX idx_drafts_owner_ticket (site_id, ticket_key, owner_account_id, updated_at),
      INDEX idx_drafts_session (session_id, version),
      INDEX idx_drafts_expires (expires_at),
      INDEX idx_drafts_deleted (deleted_at)
    )`,
  },
  {
    name: 'v006_create_criteria_approved_versions',
    sql: `CREATE TABLE IF NOT EXISTS criteria_approved_versions (
      approved_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      version_num INT NOT NULL,
      draft_id VARCHAR(36) NOT NULL,
      draft_version INT NOT NULL,
      criteria_json_exact JSON NOT NULL,
      open_decisions_json JSON NOT NULL,
      author_account_id VARCHAR(128) NOT NULL,
      request_id VARCHAR(36) NOT NULL,
      approved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (approved_id),
      UNIQUE KEY uq_approved_ticket_version (site_id, ticket_key, version_num),
      UNIQUE KEY uq_approved_ticket_request (site_id, ticket_key, request_id)
    )`,
  },
  {
    name: 'v007_create_guidance_records',
    sql: `CREATE TABLE IF NOT EXISTS guidance_records (
      guidance_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      criteria_version_num INT NULL,
      criteria_status VARCHAR(32) NOT NULL DEFAULT 'none',
      response_json JSON NOT NULL,
      source_versions_json JSON NOT NULL,
      freshness VARCHAR(32) NOT NULL DEFAULT 'unknown',
      job_id VARCHAR(36) NOT NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (guidance_id),
      INDEX idx_guidance_owner_ticket (site_id, ticket_key, owner_account_id, updated_at),
      INDEX idx_guidance_freshness (site_id, ticket_key, freshness),
      INDEX idx_guidance_expires (expires_at),
      INDEX idx_guidance_deleted (deleted_at)
    )`,
  },
  {
    name: 'v008_create_source_records',
    sql: `CREATE TABLE IF NOT EXISTS source_records (
      source_record_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      source_id VARCHAR(255) NOT NULL,
      source_type VARCHAR(32) NOT NULL,
      source_version_ref VARCHAR(255) NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'not_connected',
      last_checked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      metadata_json JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (source_record_id),
      UNIQUE KEY uq_source_owner_ticket (site_id, ticket_key, owner_account_id, source_id),
      INDEX idx_source_status (site_id, ticket_key, owner_account_id, status),
      INDEX idx_source_deleted (deleted_at)
    )`,
  },
  {
    name: 'v009_create_jobs',
    sql: `CREATE TABLE IF NOT EXISTS jobs (
      job_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      type VARCHAR(32) NOT NULL,
      state VARCHAR(32) NOT NULL DEFAULT 'queued',
      request_id VARCHAR(36) NOT NULL,
      idempotency_key VARCHAR(255) NOT NULL,
      input_ref_json JSON NOT NULL,
      result_ref_json JSON NULL,
      error_code VARCHAR(64) NULL,
      error_message_safe VARCHAR(1024) NULL,
      attempt_count INT NOT NULL DEFAULT 0,
      started_at DATETIME(3) NULL,
      finished_at DATETIME(3) NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (job_id),
      UNIQUE KEY uq_job_idempotency (site_id, idempotency_key),
      INDEX idx_job_owner_ticket (site_id, ticket_key, owner_account_id, created_at),
      INDEX idx_job_state (site_id, state, updated_at),
      INDEX idx_job_request (request_id),
      INDEX idx_job_expires (expires_at),
      INDEX idx_job_deleted (deleted_at)
    )`,
  },
  {
    name: 'v010_create_request_receipts',
    sql: `CREATE TABLE IF NOT EXISTS request_receipts (
      request_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      operation VARCHAR(64) NOT NULL,
      target_type VARCHAR(32) NULL,
      target_id VARCHAR(64) NULL,
      request_hash VARCHAR(128) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'in_progress',
      result_json JSON NULL,
      error_json JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      completed_at DATETIME(3) NULL,
      expires_at DATETIME(3) NULL,
      PRIMARY KEY (request_id),
      INDEX idx_receipt_owner_op (site_id, ticket_key, owner_account_id, operation, created_at),
      INDEX idx_receipt_expires (expires_at)
    )`,
  },
  {
    name: 'v011_create_ai_spending_ledger',
    sql: `CREATE TABLE IF NOT EXISTS ai_spending_ledger (
      spend_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      accounting_period VARCHAR(32) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      job_id VARCHAR(36) NULL,
      request_id VARCHAR(36) NOT NULL,
      provider VARCHAR(64) NOT NULL,
      model VARCHAR(128) NOT NULL,
      reserved_amount DECIMAL(14,6) NOT NULL DEFAULT 0,
      actual_amount DECIMAL(14,6) NULL,
      currency_unit VARCHAR(16) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'reserved',
      settlement_key VARCHAR(255) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      settled_at DATETIME(3) NULL,
      retention_until DATETIME(3) NOT NULL,
      PRIMARY KEY (spend_id),
      UNIQUE KEY uq_spend_settlement (site_id, settlement_key),
      INDEX idx_spend_period (site_id, accounting_period, status),
      INDEX idx_spend_request (site_id, request_id),
      INDEX idx_spend_ticket (site_id, ticket_key),
      INDEX idx_spend_retention (retention_until)
    )`,
  },
  {
    name: 'v012_create_ai_budget_periods',
    sql: `CREATE TABLE IF NOT EXISTS ai_budget_periods (
      budget_period_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      accounting_period VARCHAR(32) NOT NULL,
      limit_amount DECIMAL(14,6) NOT NULL,
      reserved_amount DECIMAL(14,6) NOT NULL DEFAULT 0,
      settled_amount DECIMAL(14,6) NOT NULL DEFAULT 0,
      currency_unit VARCHAR(16) NOT NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (budget_period_id),
      UNIQUE KEY uq_budget_site_period (site_id, accounting_period)
    )`,
  },
  {
    name: 'v013_create_deletion_markers',
    sql: `CREATE TABLE IF NOT EXISTS deletion_markers (
      marker_id VARCHAR(36) NOT NULL,
      site_id VARCHAR(64) NOT NULL,
      ticket_key VARCHAR(64) NOT NULL,
      owner_account_id VARCHAR(128) NULL,
      record_type VARCHAR(64) NOT NULL,
      record_id VARCHAR(64) NOT NULL,
      deletion_reason VARCHAR(32) NOT NULL,
      deleted_by VARCHAR(128) NOT NULL,
      deleted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      tombstone_expires_at DATETIME(3) NULL,
      PRIMARY KEY (marker_id),
      UNIQUE KEY uq_marker_record (site_id, record_type, record_id),
      INDEX idx_marker_lookup (site_id, ticket_key, owner_account_id, record_type),
      INDEX idx_marker_expires (tombstone_expires_at)
    )`,
  },
];

export const EXPECTED_MIGRATION_NAMES = MIGRATIONS.map((m) => m.name);