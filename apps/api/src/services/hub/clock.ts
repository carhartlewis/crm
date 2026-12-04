import { DEDUPE_KEYS, utcDay } from "@comp/core/events";
import {
  EVIDENCE_FREQUENCIES,
  isOneOf,
  SEVERITIES,
  PERSON_CHECK_KINDS,
  VENDOR_DOCUMENT_KINDS,
} from "@comp/core/compliance";
import { deviceStaleEvents } from "../devices/clock.ts";
import type { ClockRow, HubRecordInput } from "./hub-store.ts";

/**
 * The clock (ADR 0054, spec 8.9): time becomes events. Every 5 minutes the `clock` job reads each
 * time column for values whose moment (the value less its offset) fell in the window, and records
 * one event per moment with the dedupe keys of spec 8.6, so a window read twice records nothing
 * new. Pure: the store reads the rows, the hub records the events.
 */

const DAY_MS = 86_400_000;

/** How far back each pass looks: a clock that was down for less than this misses nothing. */
export const CLOCK_WINDOW_MS = 60 * 60_000;

/** `policy.review_due { due_soon }` and `risk_acceptance.expiring`, this long before the date. */
export const DUE_SOON_DAYS = 14;

/** `vendor_document.expiring` comes this long before a report's `valid_until` (9.3 step 7). */
export const REPORT_EXPIRING_DAYS = 30;

/** The day closes for every workspace this long after UTC midnight. */
const DAY_CLOSE_MS = 5 * 60_000;

/**
 * An evidence item's window (spec 7.0): it is `due_soon` this many days before its proof lapses.
 * `once` items never fall due.
 */
export const EVIDENCE_WINDOW_DAYS: Readonly<
  Record<(typeof EVIDENCE_FREQUENCIES)[number], number | null>
> = {
  once: null,
  monthly: 7,
  quarterly: 14,
  semi_annual: 21,
  yearly: 30,
};

const severityOf = (value: string | null) =>
  value !== null && isOneOf(SEVERITIES, value) ? value : null;

const daysBefore = (at: Date, days: number) => new Date(at.getTime() - days * DAY_MS);

/** The events of one time column value whose moment is in `(from, to]`. */
function rowEvents(row: ClockRow, from: Date, to: Date): HubRecordInput[] {
  const inWindow = (moment: Date) =>
    moment.getTime() > from.getTime() && moment.getTime() <= to.getTime();

  const { workspaceId } = row;

  switch (row.kind) {
    case "signal_fix_by":
      return inWindow(row.at)
        ? [
            {
              workspaceId,
              type: "control_signal.overdue",
              subjectId: row.id,
              payload: { severity: severityOf(row.severity) },
              dedupeKey: DEDUPE_KEYS.overdue(row.id, row.at),
            },
          ]
        : [];
    case "evidence_valid_until": {
      const events: HubRecordInput[] = [];

      const window = isOneOf(EVIDENCE_FREQUENCIES, row.frequency)
        ? EVIDENCE_WINDOW_DAYS[row.frequency]
        : null;

      if (window !== null && inWindow(daysBefore(row.at, window)))
        events.push({
          workspaceId,
          type: "evidence.due",
          subjectId: row.id,
          payload: { kind: "due_soon" },
          dedupeKey: DEDUPE_KEYS.due(row.id, "due_soon", row.at),
        });

      if (inWindow(row.at))
        events.push({
          workspaceId,
          type: "evidence.due",
          subjectId: row.id,
          payload: { kind: "expired" },
          dedupeKey: DEDUPE_KEYS.due(row.id, "expired", row.at),
        });

      return events;
    }

    case "person_check_valid_until":
      return inWindow(row.at) && isOneOf(PERSON_CHECK_KINDS, row.checkKind)
        ? [
            {
              workspaceId,
              type: "person_check.expired",
              subjectId: row.id,
              payload: { kind: row.checkKind },
              dedupeKey: DEDUPE_KEYS.check(row.id, row.at),
            },
          ]
        : [];
    case "policy_next_review": {
      const events: HubRecordInput[] = [];

      if (inWindow(daysBefore(row.at, DUE_SOON_DAYS)))
        events.push({
          workspaceId,
          type: "policy.review_due",
          subjectId: row.id,
          payload: { kind: "due_soon" },
          dedupeKey: DEDUPE_KEYS.review(row.id, "due_soon", row.at),
        });

      if (inWindow(row.at))
        events.push({
          workspaceId,
          type: "policy.review_due",
          subjectId: row.id,
          payload: { kind: "overdue" },
          dedupeKey: DEDUPE_KEYS.review(row.id, "overdue", row.at),
        });

      return events;
    }

    case "vendor_review_due":
      return inWindow(row.at)
        ? [
            {
              workspaceId,
              type: "vendor.review_due",
              subjectId: row.id,
              payload: { kind: "overdue" },
              dedupeKey: DEDUPE_KEYS.vendorReview(row.id, row.at),
            },
          ]
        : [];
    case "risk_acceptance_expires": {
      const events: HubRecordInput[] = [];

      if (inWindow(daysBefore(row.at, DUE_SOON_DAYS)))
        events.push({
          workspaceId,
          type: "risk_acceptance.expiring",
          subjectId: row.id,
          payload: { riskId: row.riskId },
          dedupeKey: DEDUPE_KEYS.acceptance(row.id, "expiring", row.at),
        });

      if (inWindow(row.at))
        events.push({
          workspaceId,
          type: "risk_acceptance.expired",
          subjectId: row.id,
          payload: { riskId: row.riskId },
          dedupeKey: DEDUPE_KEYS.acceptance(row.id, "expired", row.at),
        });

      return events;
    }

    case "report_valid_until": {
      if (!isOneOf(VENDOR_DOCUMENT_KINDS, row.documentKind)) return [];

      const events: HubRecordInput[] = [];
      const payload = { kind: row.documentKind };

      if (inWindow(daysBefore(row.at, REPORT_EXPIRING_DAYS)))
        events.push({
          workspaceId,
          type: "vendor_document.expiring",
          subjectId: row.id,
          payload,
          dedupeKey: DEDUPE_KEYS.report(row.id, "expiring", row.at),
        });

      if (inWindow(row.at))
        events.push({
          workspaceId,
          type: "vendor_document.expired",
          subjectId: row.id,
          payload,
          dedupeKey: DEDUPE_KEYS.report(row.id, "expired", row.at),
        });

      return events;
    }

    case "device_last_check_in":
      return deviceStaleEvents(row, from, to);
  }
}

/**
 * The day that closed, once the clock passes 00:05 UTC: yesterday. Null before 00:05, when the
 * day before yesterday already closed in an earlier pass.
 */
export function closedDay(now: Date): string | null {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  if (now.getTime() < midnight + DAY_CLOSE_MS) return null;

  return utcDay(new Date(midnight - DAY_MS));
}

/**
 * Every event of one clock pass: the time columns' moments in `(from, to]`, and the closed day
 * of every workspace with an active framework.
 */
export function planClock(
  rows: readonly ClockRow[],
  dayWorkspaces: readonly string[],
  from: Date,
  to: Date,
): HubRecordInput[] {
  const events = rows.flatMap((row) => rowEvents(row, from, to));
  const day = closedDay(to);

  if (day !== null)
    for (const workspaceId of dayWorkspaces)
      events.push({
        workspaceId,
        type: "workspace.day_closed",
        subjectId: workspaceId,
        payload: { day },
        dedupeKey: DEDUPE_KEYS.day(workspaceId, day),
      });

  return events;
}
