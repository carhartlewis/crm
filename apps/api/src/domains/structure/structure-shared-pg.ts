import type { FRAMEWORK_CHANGES } from "@comp/core/events";
import type { DbTx } from "../../platform/txid.ts";
import { invalid, notFound } from "../compliance/context.ts";
import type { WriteCtx } from "../compliance/context-pg.ts";
import { lockFrameworkStructure, rescoreFramework } from "../compliance/rescore-pg.ts";
import { lockControls } from "../hub/writers/columns/control-columns-pg.ts";
import { recomputeControls } from "../hub/writers/control-state-pg.ts";

/** What the structure adapters share (ADR 0067): the rows they edit and how a write settles. */

/**
 * A framework of the workspace that can be edited: it exists and is not archived. It takes the
 * framework's structure lock first, so writes to one framework run one after the other: each reads
 * the codes and links the one before committed, and rescores after it (ADR 0067). A structure
 * write takes it before it locks any control, so two of them never wait on each other.
 */
export async function editableFramework(tx: DbTx, workspaceId: string, id: string) {
  if (!(await tx.orm.public.Framework.where({ workspaceId, id }).select("id").first())) {
    throw notFound("framework");
  }

  await lockFrameworkStructure(tx, id);

  const framework = await tx.orm.public.Framework.where({ workspaceId, id }).first();

  if (!framework) throw notFound("framework");

  if (framework.status !== "active") {
    throw invalid("This framework is archived. Adopt it again to restore it.");
  }

  return framework;
}

/**
 * A requirement of the workspace and its framework, which must be editable. The requirement is
 * read after the framework's structure lock, so it holds what earlier writes committed.
 */
export async function requirementOf(tx: DbTx, workspaceId: string, id: string) {
  const found = await tx.orm.public.Requirement.where({ workspaceId, id })
    .select("frameworkId")
    .first();

  if (!found) throw notFound("requirement");

  const framework = await editableFramework(tx, workspaceId, found.frameworkId);
  const requirement = await tx.orm.public.Requirement.where({ workspaceId, id }).first();

  if (!requirement) throw notFound("requirement");

  return { requirement, framework };
}

/** A requirement that is not removed. */
export async function liveRequirementOf(tx: DbTx, workspaceId: string, id: string) {
  const found = await requirementOf(tx, workspaceId, id);

  if (found.requirement.removedAt !== null) {
    throw invalid("This requirement is removed. Restore it first.");
  }

  return found;
}

/** The codes of a framework's live requirements, besides `except`. */
export async function liveCodes(tx: DbTx, frameworkId: string, except?: string) {
  const rows = await tx.orm.public.Requirement.where({ frameworkId })
    .where((row) => row.removedAt.isNull())
    .select("id", "code")
    .all();

  return new Set(rows.flatMap((row) => (row.id === except ? [] : [row.code])));
}

/**
 * Takes the workspace's lock on custom codes until the transaction ends, before a write reads the
 * codes it holds to pick or check a new one (`CUSTOM-<n>`, `E-<domain>-C<n>`), so two writes never
 * pick one code. A write takes it before locking controls.
 */
export async function lockCustomCodes(tx: DbTx, workspaceId: string) {
  await tx.execute(
    tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`codes:${workspaceId}`}, 0))`
      .affectedCount()
      .build(),
  );
}

/** Locks controls in id order before a write that links or recomputes them (spec 8.3). */
export const lockForLinks = (ctx: WriteCtx, controlIds: readonly string[]) =>
  ctx.run(lockControls(ctx.tx, ctx.caller.workspaceId, controlIds));

/**
 * Settles a structure write: rescores the frameworks it touched, then recomputes the controls and
 * evidence items it touched as a library call of `ControlStateWriter`, as the evidence store does
 * (spec 5.6). The hub's derived columns are never written here.
 */
export async function settle(
  ctx: WriteCtx,
  touched: {
    readonly frameworkIds?: readonly string[];
    readonly controlIds?: readonly string[];
    readonly evidenceIds?: readonly string[];
  },
) {
  const { tx, caller, now, event, run } = ctx;

  // In id order, so two writes never wait on each other's framework locks.
  for (const frameworkId of [...new Set(touched.frameworkIds ?? [])].toSorted()) {
    // oxlint-disable-next-line no-await-in-loop -- one framework after another, in one transaction.
    await rescoreFramework(tx, caller.workspaceId, frameworkId);
  }

  const controlIds = [...new Set(touched.controlIds ?? [])];
  const evidenceIds = [...new Set(touched.evidenceIds ?? [])];

  if (controlIds.length === 0 && evidenceIds.length === 0) return;

  await run(
    recomputeControls(
      tx,
      { workspaceId: caller.workspaceId, now, emit: event },
      { controlIds, evidenceIds },
    ),
  );
}

/** Records `framework.changed` for a framework, in the write's transaction. */
export const frameworkChanged = (
  ctx: WriteCtx,
  framework: { readonly id: string; readonly key: string },
  change: (typeof FRAMEWORK_CHANGES)[number],
) =>
  ctx.event({
    type: "framework.changed",
    subjectId: framework.id,
    payload: { key: framework.key, change },
  });
