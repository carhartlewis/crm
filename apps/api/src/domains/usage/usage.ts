import { Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import {
  isUsageMonth,
  isUsageOrigin,
  USAGE_ORIGIN_LABELS,
  usageDollars,
  usageJobLabel,
  usageMonthOf,
  usageMonthRange,
} from "@comp/core/usage";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { type Grouped, UsageStore } from "./usage-store.ts";

/**
 * What a workspace's paid calls cost (ADR 0027), from the `usage_event` ledger: the Usage page,
 * a record's Agent tab and the CSV export members bill from. Members see prices; admins also see
 * what the calls cost us.
 */

export interface UsageActor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
}

export interface UsageLine {
  readonly key: string;
  readonly label: string;
  readonly calls: number;
  readonly priceMicro: number;
  readonly costMicro: number | null;
}

export interface UsageSummary {
  readonly month: string;
  readonly currentMonth: string;
  readonly calls: number;
  readonly priceMicro: number;
  readonly costMicro: number | null;
  readonly markupBps: number;
  readonly days: readonly { readonly day: string; readonly priceMicro: number }[];
  readonly members: readonly UsageLine[];
  readonly origins: readonly UsageLine[];
  readonly jobs: readonly UsageLine[];
}

export type { UsageExportRow } from "./usage-store.ts";

type Failure = NotFound | NoActiveWorkspace | Invalid;

export interface UsageService {
  readonly summary: (
    actor: UsageActor,
    month: string | undefined,
  ) => Effect.Effect<UsageSummary, Failure>;
  readonly record: (
    actor: UsageActor,
    recordId: string,
  ) => Effect.Effect<{ calls: number; priceMicro: number }, Failure>;
  /** The month as CSV text, one row per call. */
  readonly exportCsv: (
    actor: UsageActor,
    month: string | undefined,
  ) => Effect.Effect<string, Failure>;
}

const isAdmin = (role: string | null) => role === "owner" || role === "admin";

/** Biggest spend first. */
const byPrice = (left: UsageLine, right: UsageLine) => right.priceMicro - left.priceMicro;

/** One CSV field: quoted when it holds a comma, quote or line break. */
function csvField(value: string) {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** This month as `YYYY-MM`, by the Effect clock. */
const currentMonth = Effect.map(DateTime.nowAsDate, usageMonthOf);

export class Usage extends Context.Service<Usage, UsageService>()("@comp/api/usage/Usage") {
  /** Needs a `UsageStore`. */
  static readonly layer = Layer.effect(
    Usage,
    Effect.gen(function* () {
      const store = yield* UsageStore;

      /** The workspace and the caller's role, or why there is none. */
      const scope = Effect.fnUntraced(function* (actor: UsageActor, month: string | undefined) {
        const workspaceId = actor.activeWorkspaceId;

        if (!workspaceId) return yield* new NoActiveWorkspace({ message: "Choose a workspace" });

        const chosen = month ?? (yield* currentMonth);

        if (!isUsageMonth(chosen)) {
          return yield* new Invalid({ message: "Give a month as YYYY-MM" });
        }

        const role = yield* store.role(workspaceId, actor.userId);

        if (role === null) return yield* new NotFound({ message: "Workspace not found" });

        return { workspaceId, month: chosen, range: usageMonthRange(chosen), admin: isAdmin(role) };
      });

      const summary = Effect.fn("Usage.summary")(function* (
        actor: UsageActor,
        month: string | undefined,
      ) {
        const { workspaceId, month: chosen, range, admin } = yield* scope(actor, month);

        const [days, members, origins, jobs, markupBps] = yield* Effect.all(
          [
            store.grouped(workspaceId, range, "day"),
            store.grouped(workspaceId, range, "member"),
            store.grouped(workspaceId, range, "origin"),
            store.grouped(workspaceId, range, "job"),
            store.markupBps(workspaceId),
          ],
          { concurrency: "unbounded" },
        );

        const line = (row: Grouped, label: string): UsageLine => ({
          key: row.key,
          label,
          calls: row.calls,
          priceMicro: row.price,
          costMicro: admin ? row.cost : null,
        });

        return {
          month: chosen,
          currentMonth: yield* currentMonth,
          calls: days.reduce((sum, row) => sum + row.calls, 0),
          priceMicro: days.reduce((sum, row) => sum + row.price, 0),
          costMicro: admin ? days.reduce((sum, row) => sum + row.cost, 0) : null,
          markupBps,
          days: days.map((row) => ({ day: row.key, priceMicro: row.price })),
          members: members.map((row) => line(row, row.label ?? "Former member")).toSorted(byPrice),
          origins: origins
            .map((row) =>
              line(row, isUsageOrigin(row.key) ? USAGE_ORIGIN_LABELS[row.key] : row.key),
            )
            .toSorted(byPrice),
          jobs: jobs.map((row) => line(row, usageJobLabel(row.key))).toSorted(byPrice),
        };
      }, dieOnStoreError);

      const record = Effect.fn("Usage.record")(function* (actor: UsageActor, recordId: string) {
        const { workspaceId } = yield* scope(actor, undefined);
        const total = yield* store.record(workspaceId, recordId);

        return { calls: total.calls, priceMicro: total.price };
      }, dieOnStoreError);

      const exportCsv = Effect.fn("Usage.exportCsv")(function* (
        actor: UsageActor,
        month: string | undefined,
      ) {
        const { workspaceId, range, admin } = yield* scope(actor, month);
        const rows = yield* store.rows(workspaceId, range);

        const header = [
          "date",
          "member",
          "origin",
          "job",
          "outcome",
          "record_kind",
          "record_id",
          "price_usd",
          ...(admin ? ["cost_usd"] : []),
        ];

        const lines = rows.map((row) =>
          [
            row.createdAt.toISOString(),
            row.member,
            row.origin,
            row.contract,
            row.outcome,
            row.recordKind ?? "",
            row.recordId ?? "",
            usageDollars(row.priceMicro),
            ...(admin ? [usageDollars(row.costMicro)] : []),
          ]
            .map(csvField)
            .join(","),
        );

        return `${[header.join(","), ...lines].join("\n")}\n`;
      }, dieOnStoreError);

      return Usage.of({ summary, record, exportCsv });
    }),
  );
}
