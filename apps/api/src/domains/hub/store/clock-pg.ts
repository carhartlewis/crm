/** The clock's reads on Postgres (ADR 0054, spec 8.9): time columns through their partial indexes. */
import type { Pool, QueryResultRow } from "pg";
import { DEVICE_CLOCK_ROWS } from "../../devices/clock.ts";
import { many } from "../../workflows/workflow-store-pg.ts";
import type { ClockRow } from "../hub-store.ts";

/** The time columns of spec 8.9 with a moment in `($1, $2]` (offsets of `clock.ts`). */
const CLOCK_ROWS = `
  SELECT 'signal_fix_by' AS kind, id, workspace_id, fix_by AS at, severity AS extra
    FROM control_signal
   WHERE outcome = 'fail' AND fix_by IS NOT NULL AND fix_by > $1 AND fix_by <= $2
  UNION ALL
  SELECT 'evidence_valid_until', id, workspace_id, valid_until, frequency
    FROM evidence
   WHERE valid_until IS NOT NULL AND not_applicable_reason IS NULL
     AND valid_until > $1 AND valid_until <= $2::timestamptz + interval '30 days'
     AND (valid_until <= $2 OR valid_until - make_interval(days => CASE frequency
            WHEN 'monthly' THEN 7 WHEN 'quarterly' THEN 14 WHEN 'semi_annual' THEN 21
            WHEN 'yearly' THEN 30 ELSE 0 END) BETWEEN $1::timestamptz + interval '1 microsecond' AND $2)
  UNION ALL
  SELECT 'person_check_valid_until', id, workspace_id, valid_until, kind
    FROM person_check
   WHERE valid_until IS NOT NULL AND status IN ('passed', 'exempt')
     AND valid_until > $1 AND valid_until <= $2
  UNION ALL
  SELECT 'policy_next_review', id, workspace_id, next_review_at, NULL
    FROM policy
   WHERE next_review_at IS NOT NULL AND status = 'published'
     AND next_review_at > $1 AND next_review_at <= $2::timestamptz + interval '14 days'
     AND (next_review_at <= $2 OR next_review_at - interval '14 days' > $1)
  UNION ALL
  SELECT 'vendor_review_due', id, workspace_id, review_due_at, NULL
    FROM vendor
   WHERE review_due_at IS NOT NULL AND status <> 'archived'
     AND review_due_at > $1 AND review_due_at <= $2
  UNION ALL
  SELECT 'risk_acceptance_expires', id, workspace_id, expires_at, risk_id
    FROM risk_acceptance
   WHERE revoked_at IS NULL
     AND expires_at > $1 AND expires_at <= $2::timestamptz + interval '14 days'
     AND (expires_at <= $2 OR expires_at - interval '14 days' > $1)
  UNION ALL
  SELECT 'report_valid_until', d.id, d.workspace_id, d.valid_until, d.kind
    FROM vendor_document d JOIN vendor v ON v.id = d.vendor_id
   WHERE d.valid_until IS NOT NULL AND v.status <> 'archived'
     AND d.valid_until > $1 AND d.valid_until <= $2::timestamptz + interval '30 days'
     AND (d.valid_until <= $2 OR d.valid_until - interval '30 days' > $1)
  UNION ALL ${DEVICE_CLOCK_ROWS}`;

interface ClockDbRow extends QueryResultRow {
  readonly kind: string;
  readonly id: string;
  readonly workspace_id: string;
  readonly at: Date;
  readonly extra: string | null;
}

function clockRowOf(row: ClockDbRow): ClockRow[] {
  const base = { id: row.id, workspaceId: row.workspace_id, at: row.at };

  switch (row.kind) {
    case "signal_fix_by":
      return [{ ...base, kind: "signal_fix_by", severity: row.extra }];
    case "evidence_valid_until":
      return [{ ...base, kind: "evidence_valid_until", frequency: row.extra ?? "" }];
    case "person_check_valid_until":
      return [{ ...base, kind: "person_check_valid_until", checkKind: row.extra ?? "" }];
    case "policy_next_review":
      return [{ ...base, kind: "policy_next_review" }];
    case "vendor_review_due":
      return [{ ...base, kind: "vendor_review_due" }];
    case "risk_acceptance_expires":
      return row.extra ? [{ ...base, kind: "risk_acceptance_expires", riskId: row.extra }] : [];
    case "report_valid_until":
      return row.extra ? [{ ...base, kind: "report_valid_until", documentKind: row.extra }] : [];
    case "device_last_check_in":
      return [{ ...base, kind: "device_last_check_in" }];
    default:
      return [];
  }
}

/** `HubStore.clockRows`. */
export const clockRows = async (pool: Pool, from: Date, to: Date) =>
  (await many(pool, CLOCK_ROWS, [from, to], (row: ClockDbRow) => row)).flatMap(clockRowOf);

/** `HubStore.dayWorkspaces`: workspaces with an active framework. */
export const dayWorkspaces = (pool: Pool) =>
  many(
    pool,
    "SELECT DISTINCT workspace_id FROM framework WHERE status = 'active' ORDER BY workspace_id",
    [],
    (row: { workspace_id: string }) => row.workspace_id,
  );
