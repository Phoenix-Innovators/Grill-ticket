// DB-02: ordered, append-only list of schema migrations.
//
// Rules:
// - Never edit or reorder an entry once it has shipped. Add a new one instead.
// - Names are stable IDs: vNNN_short_description. Forge SQL records each name
//   per installation and runs it only once.
// - Every statement must be safe to re-run (IF NOT EXISTS / IF EXISTS), so
//   retries after a partial failure do not break.
//
// The real tables come from the DB-01 (#1) schema design. Until that is agreed,
// only the bootstrap table below exists so the pipeline can be built and tested.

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
  // TODO(DB-01): add v003+ for the agreed entities, indexes and constraints.
];

export const EXPECTED_MIGRATION_NAMES = MIGRATIONS.map((m) => m.name);
