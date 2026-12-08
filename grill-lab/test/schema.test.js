// DB-02: checks that the migration list matches the DB-01 schema and is safe
// to run on Forge SQL. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MIGRATIONS } from '../src/db/migrations.js';

const SCHEMA_DOC = new URL('../../docs/db/schema.md', import.meta.url);

// Table names from the "### N) `table_name`" headings in docs/db/schema.md.
const documentedTables = () =>
    [...readFileSync(SCHEMA_DOC, 'utf8').matchAll(/^### \d+\) `([a-z_]+)`/gm)].map((m) => m[1]);

const createdTable = (sql) => sql.match(/CREATE TABLE IF NOT EXISTS (\w+)/)?.[1];
const ddl = MIGRATIONS.filter((m) => /^\s*CREATE TABLE/i.test(m.sql));

test('shipped migrations are unchanged and stay first', () => {
    assert.equal(MIGRATIONS[0].name, 'v001_create_schema_meta');
    assert.equal(MIGRATIONS[1].name, 'v002_seed_schema_meta');
});

test('migration names are unique and numbered in order', () => {
    const numbers = MIGRATIONS.map((m) => {
        const match = m.name.match(/^v(\d{3})_[a-z0-9_]+$/);
        assert.ok(match, `bad migration name: ${m.name}`);
        return Number(match[1]);
    });
    numbers.forEach((n, i) => assert.equal(n, i + 1, `expected v${String(i + 1).padStart(3, '0')}, got ${MIGRATIONS[i].name}`));
});

test('every table in docs/db/schema.md has a migration', () => {
    const tables = documentedTables();
    assert.equal(tables.length, 11, 'schema doc should list 11 tables');
    const created = new Set(ddl.map((m) => createdTable(m.sql)));
    for (const table of tables) assert.ok(created.has(table), `missing migration for ${table}`);
});

test('each migration is one re-runnable statement', () => {
    for (const m of MIGRATIONS) {
        assert.ok(!m.sql.trim().replace(/;$/, '').includes(';'), `${m.name} has more than one statement`);
        assert.match(m.sql, /^\s*(CREATE TABLE IF NOT EXISTS|INSERT IGNORE)/, `${m.name} is not safe to re-run`);
    }
});

test('tables have a primary key and no foreign keys (unsupported by Forge SQL)', () => {
    for (const m of ddl) {
        assert.match(m.sql, /PRIMARY KEY/, `${m.name} has no primary key`);
        assert.doesNotMatch(m.sql, /FOREIGN KEY|REFERENCES/i, `${m.name} declares a foreign key`);
    }
});

test('JSON and TEXT columns have no DB default (the app writes them)', () => {
    for (const m of ddl) {
        for (const line of m.sql.split('\n')) {
            if (/\s(JSON|TEXT)\b/.test(line)) {
                assert.doesNotMatch(line, /DEFAULT/i, `${m.name}: ${line.trim()}`);
            }
        }
    }
});

// utf8mb4 = 4 bytes per character; TiDB's index key limit is 3072 bytes.
const columnBytes = (type) => {
    const varchar = type.match(/^VARCHAR\((\d+)\)/i);
    if (varchar) return Number(varchar[1]) * 4;
    if (/^INT/i.test(type)) return 4;
    if (/^DATETIME/i.test(type)) return 8;
    if (/^DECIMAL/i.test(type)) return 16;
    return Infinity; // TEXT/JSON cannot be indexed without a prefix
};

test('every index fits within the 3072-byte key limit', () => {
    for (const m of ddl) {
        const columns = Object.fromEntries(
            [...m.sql.matchAll(/^\s*([a-z_]+) ([A-Z]+(?:\([\d,]+\))?)/gm)].map((c) => [c[1], c[2]]),
        );
        for (const idx of m.sql.matchAll(/(?:PRIMARY KEY|UNIQUE KEY \w+|INDEX \w+) \(([^)]+)\)/g)) {
            const cols = idx[1].split(',').map((c) => c.trim());
            const bytes = cols.reduce((sum, c) => {
                assert.ok(columns[c], `${m.name}: index uses unknown column ${c}`);
                return sum + columnBytes(columns[c]);
            }, 0);
            assert.ok(bytes <= 3072, `${m.name}: index (${idx[1]}) is ${bytes} bytes`);
        }
    }
});