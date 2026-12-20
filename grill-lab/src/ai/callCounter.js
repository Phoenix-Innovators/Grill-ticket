// BE-07 (#77): counts AI calls against the shared limits before each call.
// The counter lives in Forge SQL (`ai_budget_periods`, DB-01), with `currency_unit = 'calls'`.
// Each increment is one conditional UPDATE, so two calls at the same time can never go over a limit.
// A call that was sent is never given back, even if it timed out: its outcome is unknown.

import crypto from 'node:crypto';
import sql from '@forge/sql';
import { ensureSchemaReady } from '../db/status.js';
import { CALL_COUNTER_SCOPE, periodKeys } from './limits.js';

/** Forge SQL store for one counter. Each function is one statement. `scope` keeps counters apart. */
export function createSqlCounterStore(scope = CALL_COUNTER_SCOPE) {
  return {
    /** Creates the counter row for this period if it doesn't exist yet. */
    async ensurePeriod(key, limit) {
      await sql
        .prepare(
          `INSERT INTO ai_budget_periods
             (budget_period_id, site_id, accounting_period, limit_amount, currency_unit)
           VALUES (?, ?, ?, ?, 'calls')
           ON DUPLICATE KEY UPDATE budget_period_id = budget_period_id`,
        )
        .bindParams(crypto.randomUUID(), scope, key, limit)
        .execute();
    },

    /** Adds one call if that stays within the limit. Returns false when the limit is reached. */
    async tryIncrement(key) {
      const res = await sql
        .prepare(
          `UPDATE ai_budget_periods
           SET reserved_amount = reserved_amount + 1, version = version + 1,
               updated_at = CURRENT_TIMESTAMP(3)
           WHERE site_id = ? AND accounting_period = ?
             AND reserved_amount + 1 <= limit_amount`,
        )
        .bindParams(scope, key)
        .execute();
      return Number(res?.rows?.affectedRows ?? 0) === 1;
    },

    /** Gives one call back. Only used when the call was never sent. */
    async decrement(key) {
      await sql
        .prepare(
          `UPDATE ai_budget_periods
           SET reserved_amount = reserved_amount - 1, version = version + 1,
               updated_at = CURRENT_TIMESTAMP(3)
           WHERE site_id = ? AND accounting_period = ? AND reserved_amount > 0`,
        )
        .bindParams(scope, key)
        .execute();
    },
  };
}

/** The counter for real AI calls (one shared OpenRouter key). */
export const sqlCounterStore = createSqlCounterStore(CALL_COUNTER_SCOPE);

/**
 * @param {object} [options]
 * @param {object} [options.store] Counter store (Forge SQL by default; tests pass a fake)
 * @param {boolean} [options.checkSchema] Check the schema before each use (true for Forge SQL stores)
 */
export function createCallCounter({ store = sqlCounterStore, checkSchema = store === sqlCounterStore } = {}) {
  return {
    /**
     * Takes one call from today's and this minute's limit.
     * Returns { ok: true, periods } or { ok: false, code: 'AI_LIMIT_REACHED' }.
     */
    async reserve(now = Date.now()) {
      if (checkSchema) await ensureSchemaReady();
      const taken = [];
      const giveBack = async () => {
        // Each period is given back on its own, so one failure doesn't stop the others.
        for (const done of taken) {
          try {
            await store.decrement(done);
          } catch {
            // Best effort: the AI was not called.
          }
        }
      };
      try {
        for (const { key, limit } of periodKeys(now)) {
          await store.ensurePeriod(key, limit);
          if (!(await store.tryIncrement(key))) {
            // Nothing was sent, so the periods already taken can be given back.
            await giveBack();
            return { ok: false, code: 'AI_LIMIT_REACHED' };
          }
          taken.push(key);
        }
      } catch (err) {
        await giveBack();
        throw err;
      }
      return { ok: true, periods: taken };
    },

    /** Gives a reserved call back. Only call this when the AI was never called. */
    async release(periods) {
      for (const key of periods || []) await store.decrement(key);
    },
  };
}
