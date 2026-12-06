import type { Db } from "@comp/core/db";
import { Effect, Option, Schema } from "effect";
import type { StoreError } from "../../../../platform/failures.ts";
import type { Listener, ListenerCtx, ListenerSpec } from "../../listener.ts";
import { emitEvent } from "../../writers/emit-pg.ts";
import type { ReaderUnavailable } from "../errors.ts";
import { prepareStep, step } from "../run.ts";
import { type PreparedReport, ReportReading } from "./reading.ts";
import type { ReportReader } from "./reader-adapter.ts";
import {
  cachedReading,
  keepReading,
  type ReadingCache,
  type ReportFiles,
  reportFile,
} from "./storage-adapter.ts";
import {
  markFailed,
  readDocument,
  reportRiskFacts,
  vendorName,
  writeReading,
} from "./vendor-reports-pg.ts";

/**
 * `vendor-reports` (spec 8.4, 9.3): reads a vendor's uploaded report. `prepare` reads the file
 * and asks the model for a structured result through the AI Gateway (`ReportReader`), and a
 * `Schema` that refuses unknown fields checks it; it calls no agent and needs no
 * `AGENT_PROXY_SECRET`. `apply` writes the document's period, expiry, opinion, exception count
 * and reading, one `vendor_requirement` per customer requirement (CUEC), and a vendor risk for a
 * report with exceptions, then records `vendor_document.analyzed`. A value a member typed stays.
 */

export type { PreparedReport } from "./reading.ts";

export type { ReadingCache } from "./storage-adapter.ts";

export interface VendorReportsDeps {
  readonly db: Db;
  readonly files: ReportFiles;
  /** Null without `AI_GATEWAY_API_KEY`: reports are marked `failed`. */
  readonly reader: ReportReader | null;
  /** A reading per document and file (spec 8.6 `report:<documentId>:<sha256>`), for retries. */
  readonly cache: ReadingCache;
}

const READING_CACHE_SECONDS = 7 * 24 * 3600;

const decodeCachedReading = Schema.decodeUnknownOption(Schema.fromJsonString(ReportReading));

const prepareOne = Effect.fnUntraced(function* (
  deps: VendorReportsDeps,
  workspaceId: string,
  documentId: string,
): Effect.fn.Return<PreparedReport, StoreError | ReaderUnavailable> {
  const document = yield* readDocument(deps.db, workspaceId, documentId);

  if (!document) return { kind: "gone", documentId };

  const cacheKey = `report:${documentId}:${document.sha256}`;
  const stored = yield* cachedReading(deps.cache, cacheKey);
  const cached = Option.getOrNull(decodeCachedReading(stored ?? ""));

  if (cached) return { kind: "read", documentId, reading: cached };

  if (!deps.reader) {
    return {
      kind: "failed",
      documentId,
      reason: "Reports are not read on this server.",
    };
  }

  const file = yield* reportFile(deps.files, document.fileKey);

  if (!file) return { kind: "failed", documentId, reason: "The report's file is missing." };

  const name = yield* vendorName(deps.db, workspaceId, document.vendorId);

  const reading = yield* deps.reader.read({
    file,
    kind: document.kind,
    vendorName: name ?? "the vendor",
  });

  if (!reading) {
    return { kind: "failed", documentId, reason: "The report could not be read." };
  }

  yield* keepReading(deps.cache, cacheKey, JSON.stringify(reading), READING_CACHE_SECONDS);

  return { kind: "read", documentId, reading };
});

/** The SCF control a report's exceptions are a risk of (9.3 step 6). */
export const REPORT_RISK_CONTROL = "TPM-18";

const REPORT_NAMES = new Map([
  ["soc2_type2", "SOC 2 Type II report"],
  ["soc2_type1", "SOC 2 Type I report"],
  ["iso27001", "ISO 27001 certificate"],
]);

/** A vendor risk for a report with exceptions, through `RiskWriter` (9.3 step 6). */
export const reportRisk = Effect.fnUntraced(function* (ctx: ListenerCtx, documentId: string) {
  const facts = yield* reportRiskFacts(ctx.tx, ctx.workspaceId, documentId, REPORT_RISK_CONTROL);

  if (!facts) return null;

  const { document, vendor, controlId } = facts;
  const count = document.exceptionCount;
  const report = REPORT_NAMES.get(document.kind) ?? "report";

  return yield* ctx.writers.risks.ensureForSource(ctx, {
    sourceKind: "vendor_document",
    sourceId: document.id,
    title: `${vendor.name}'s ${report} has ${count} ${count === 1 ? "exception" : "exceptions"}`,
    description: null,
    scfRiskId: null,
    category: null,
    ownerUserId: vendor.ownerUserId,
    controlIds: controlId ? [controlId] : [],
  });
});

const applyOne = Effect.fnUntraced(function* (ctx: ListenerCtx, prepared: PreparedReport) {
  const { tx, workspaceId, now } = ctx;

  if (prepared.kind === "gone") return;

  if (prepared.kind === "failed") {
    yield* markFailed(tx, workspaceId, prepared.documentId, now);

    return;
  }

  const written = yield* writeReading(tx, workspaceId, prepared.documentId, prepared.reading, now);

  if (!written) return;

  yield* reportRisk(ctx, prepared.documentId);

  yield* emitEvent(ctx, {
    type: "vendor_document.analyzed",
    subjectId: prepared.documentId,
    payload: {
      opinion: written.kind === "iso27001" ? null : prepared.reading.opinion,
      exceptions: prepared.reading.exceptions.length > 0 ? "some" : "none",
    },
  });
});

const subjects = (events: readonly { readonly subjectId: string }[]) => [
  ...new Set(events.map((event) => event.subjectId)),
];

/** Its id, version and events, without deps: the check presets read them (ADR 0057). */
export const VENDOR_REPORTS_SPEC = {
  id: "vendor-reports",
  version: 1,
  events: ["vendor_document.added"],
} as const satisfies ListenerSpec;

export function makeVendorReports(deps: VendorReportsDeps): Listener<readonly PreparedReport[]> {
  return {
    ...VENDOR_REPORTS_SPEC,
    emits: ["vendor_document.analyzed", "risk.created", "risk.updated"],
    prepare: (events, ctx) =>
      prepareStep(
        "vendor-reports",
        Effect.gen(function* () {
          const prepared: PreparedReport[] = [];

          // One model call at a time.
          for (const documentId of subjects(events)) {
            prepared.push(yield* prepareOne(deps, ctx.workspaceId, documentId));
          }

          return prepared;
        }),
      ),
    apply: (_events, prepared, ctx) =>
      step(
        "vendor-reports",
        Effect.gen(function* () {
          // One document after another.
          for (const report of prepared) {
            yield* applyOne(ctx, report);
            ctx.tally("documents");
          }
        }),
      ),
  };
}
