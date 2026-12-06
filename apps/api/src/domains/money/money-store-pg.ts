/** The Postgres adapter of `MoneyStore` (ADR 0062). */
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { RateQuote } from "@comp/core/money";
import { DEAL_STAGES, REPORTING_CURRENCY } from "@comp/core/records";
import { Effect } from "effect";
import type { Pool, PoolClient } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { pgTransact } from "../../platform/txid.ts";
import type { MoneyStoreService, MoneyTx } from "./money-store.ts";

const OPEN_STAGES = DEAL_STAGES.filter((stage) => stage.open).map((stage) => stage.id);

/** pg returns `numeric` as text and `date` as a local Date, so dates are read as text. */
interface RateRow {
  base: string;
  quote: string;
  rate: string;
  as_of: string;
  source: string;
}

interface DealRow {
  id: string;
  amount: string | null;
  currency: string;
  base_amount: string | null;
  base_currency: string | null;
  fx_rate: string | null;
  fx_rate_at: Date | null;
}

const RATE_COLUMNS = "base, quote, rate::text AS rate, as_of::text AS as_of, source";

const toQuote = (row: RateRow): RateQuote => ({
  base: row.base,
  quote: row.quote,
  rate: row.rate,
  asOf: row.as_of,
  source: row.source,
});

type Queryable = Pick<PoolClient, "query">;

async function readQuotes(db: Queryable, workspaceId: string) {
  const { rows } = await db.query<RateRow>(
    `SELECT ${RATE_COLUMNS} FROM exchange_rate WHERE workspace_id IS NULL OR workspace_id = $1`,
    [workspaceId],
  );

  return rows.map(toQuote);
}

async function readReporting(db: Queryable, workspaceId: string) {
  const { rows } = await db.query<{ reporting_currency: string }>(
    "SELECT reporting_currency FROM workspace_setting WHERE workspace_id = $1",
    [workspaceId],
  );

  return rows[0]?.reporting_currency ?? REPORTING_CURRENCY;
}

function moneyTx(client: PoolClient): MoneyTx {
  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "money.isMember",
        async () =>
          (
            await client.query(
              'SELECT 1 FROM member WHERE "organizationId" = $1 AND "userId" = $2',
              [workspaceId, userId],
            )
          ).rowCount === 1,
      ),
    reportingCurrency: (workspaceId) =>
      storeCall("money.reportingCurrency", () => readReporting(client, workspaceId)),
    setReportingCurrency: (workspaceId, currency) =>
      storeCall("money.setReportingCurrency", async () => {
        // Only this column: the row also holds the tracking key, which another screen owns.
        await client.query(
          `INSERT INTO workspace_setting (workspace_id, reporting_currency, updated_at)
           VALUES ($1, $2, now())
           ON CONFLICT (workspace_id)
           DO UPDATE SET reporting_currency = EXCLUDED.reporting_currency, updated_at = now()`,
          [workspaceId, currency],
        );
      }),
    rates: (workspaceId) => storeCall("money.rates", () => readQuotes(client, workspaceId)),
    setManualRate: (workspaceId, rate) =>
      storeCall("money.setManualRate", async () => {
        const updated = await client.query(
          `UPDATE exchange_rate SET rate = $4, as_of = $5, created_at = now()
           WHERE workspace_id = $1 AND base = $2 AND quote = $3 AND source = 'manual'`,
          [workspaceId, rate.base, rate.quote, rate.rate, rate.asOf],
        );

        if (updated.rowCount === 0) {
          await client.query(
            `INSERT INTO exchange_rate (id, base, quote, rate, as_of, source, workspace_id)
             VALUES ($1, $2, $3, $4, $5, 'manual', $6)`,
            [
              createId(ID_PREFIXES.exchange_rate),
              rate.base,
              rate.quote,
              rate.rate,
              rate.asOf,
              workspaceId,
            ],
          );
        }
      }),
    clearManualRate: (workspaceId, first, second) =>
      storeCall(
        "money.clearManualRate",
        async () =>
          ((
            await client.query(
              `DELETE FROM exchange_rate
               WHERE workspace_id = $1 AND source = 'manual'
                 AND ((base = $2 AND quote = $3) OR (base = $3 AND quote = $2))`,
              [workspaceId, first, second],
            )
          ).rowCount ?? 0) > 0,
      ),
    openDeals: (workspaceId) =>
      storeCall("money.openDeals", async () => {
        const { rows } = await client.query<DealRow>(
          `SELECT id, amount::text AS amount, currency, base_amount::text AS base_amount,
                  base_currency, fx_rate::text AS fx_rate, fx_rate_at
           FROM deal WHERE workspace_id = $1 AND stage = ANY($2)`,
          [workspaceId, OPEN_STAGES],
        );

        return rows.map((row) => ({
          id: row.id,
          amount: row.amount,
          currency: row.currency,
          base: {
            baseAmount: row.base_amount,
            baseCurrency: row.base_currency,
            fxRate: row.fx_rate,
            fxRateAt: row.fx_rate_at,
          },
        }));
      }),
    setDealBases: (workspaceId, bases) =>
      bases.length === 0
        ? Effect.void
        : storeCall("money.setDealBases", async () => {
            await client.query(
              `UPDATE deal d
               SET base_amount = v.base_amount, base_currency = v.base_currency,
                   fx_rate = v.fx_rate, fx_rate_at = v.fx_rate_at
               FROM unnest($2::text[], $3::numeric[], $4::text[], $5::numeric[], $6::timestamptz[])
                 AS v(id, base_amount, base_currency, fx_rate, fx_rate_at)
               WHERE d.workspace_id = $1 AND d.id = v.id`,
              [
                workspaceId,
                bases.map(({ id }) => id),
                bases.map(({ base }) => base.baseAmount),
                bases.map(({ base }) => base.baseCurrency),
                bases.map(({ base }) => base.fxRate),
                bases.map(({ base }) => base.fxRateAt?.toISOString() ?? null),
              ],
            );
          }),
  };
}

/** The Postgres store, on the shared pool; each transaction reads `pg_current_xact_id()`. */
export function pgMoneyStore(pool: Pool): MoneyStoreService {
  return {
    transact: (fn) => pgTransact(pool, "money.transact", (client) => fn(moneyTx(client))),
    quotesFor: (workspaceId) =>
      storeCall("money.quotesFor", async () => {
        const [reporting, quotes] = await Promise.all([
          readReporting(pool, workspaceId),
          readQuotes(pool, workspaceId),
        ]);

        return { reporting, quotes };
      }),
    saveFetched: (fetched) =>
      pgTransact(pool, "money.saveFetched", (client) =>
        storeCall("money.saveFetched", async () => {
          for (const [quote, rate] of fetched.rates) {
            // Fetched rows share a NULL workspace, which a unique key can't see: replace the day's.
            // oxlint-disable-next-line no-await-in-loop -- ten rows in one transaction.
            await client.query(
              `DELETE FROM exchange_rate
               WHERE source = 'fetched' AND workspace_id IS NULL AND base = $1 AND quote = $2 AND as_of = $3`,
              [fetched.base, quote, fetched.asOf],
            );
            // oxlint-disable-next-line no-await-in-loop -- as above.
            await client.query(
              `INSERT INTO exchange_rate (id, base, quote, rate, as_of, source, workspace_id)
               VALUES ($1, $2, $3, $4, $5, 'fetched', NULL)`,
              [
                createId(ID_PREFIXES.exchange_rate),
                fetched.base,
                quote,
                String(rate),
                fetched.asOf,
              ],
            );
          }

          await client.query(
            "DELETE FROM exchange_rate WHERE source = 'fetched' AND as_of < ($1::date - 30)",
            [fetched.asOf],
          );
        }),
      ).pipe(Effect.asVoid),
    workspacesWithOpenDeals: () =>
      storeCall("money.workspacesWithOpenDeals", async () =>
        (
          await pool.query<{ workspace_id: string }>(
            "SELECT DISTINCT workspace_id FROM deal WHERE amount IS NOT NULL AND stage = ANY($1)",
            [OPEN_STAGES],
          )
        ).rows.map((row) => row.workspace_id),
      ),
  };
}
