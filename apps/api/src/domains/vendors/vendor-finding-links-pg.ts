import { LINK_ADAPTERS } from "@comp/compliance/adapters";
import type { LinkSourceKind } from "@comp/core/compliance";
import { invalid, notFound } from "../compliance/context.ts";
import type { RunEffect, WriteCtx } from "../compliance/context-pg.ts";
import { workspaceRelease } from "../hub/listeners/control-link/control-link-pg.ts";
import { activeLinks, writeMemberLinks } from "../hub/writers/links-pg.ts";
import { pentestFindingExists } from "../pentests/sources-pg.ts";
import type { DbTx } from "../../platform/txid.ts";
import type { ControlLinksInput } from "./vendor-finding-rows.ts";

/**
 * A member's edit of a source's control links (`PATCH /api/control-links`, spec 9.1.6) through
 * `LinkWriter`, in a compliance write's transaction.
 */

/**
 * Whether each SCF control exists in the workspace's release, with its ERL items. A control the
 * source is not linked to yet must be in scope in the workspace: a member never moves a source
 * onto a control that counts toward no framework.
 */
async function checkLinkTargets(
  tx: DbTx,
  run: RunEffect,
  workspaceId: string,
  input: Pick<ControlLinksInput, "source_kind" | "source_id" | "links">,
) {
  const { links } = input;

  if (links.length === 0) return;

  const releaseId = await run(workspaceRelease(tx, workspaceId));

  if (!releaseId) throw invalid("Adopt a framework before you link controls.");

  const ids = [...new Set(links.map((link) => link.scf_control_id))];

  const controls = await tx.orm.public.ScfControl.where({ releaseId })
    .where((row) => row.id.in(ids))
    .select("id")
    .all();

  const known = new Set(controls.map((control) => control.id));
  const unknown = ids.filter((id) => !known.has(id));

  if (unknown.length > 0) throw invalid(`No SCF control ${unknown.join(", ")}.`);

  const linked = new Set(
    (await run(activeLinks(tx, workspaceId, input.source_kind, input.source_id))).map(
      (link) => link.scfControlId,
    ),
  );

  const added = ids.filter((id) => !linked.has(id));

  if (added.length > 0) {
    const inScope = await tx.orm.public.Control.where({ workspaceId, inScope: true })
      .where((row) => row.scfId.in(added))
      .select("scfId")
      .all();

    const scoped = new Set(inScope.map((control) => control.scfId));
    const outside = added.filter((id) => !scoped.has(id));

    if (outside.length > 0) {
      throw invalid(`${outside.join(", ")} is not in scope in this workspace's frameworks.`);
    }
  }

  const items = links.flatMap((link) =>
    link.evidence_code ? [{ control: link.scf_control_id, code: link.evidence_code }] : [],
  );

  if (items.length === 0) return;

  const rows = await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
    .where((row) => row.erlId.in([...new Set(items.map((item) => item.code))]))
    .select("erlId", "controlId")
    .all();

  for (const item of items) {
    if (!rows.some((row) => row.erlId === item.code && row.controlId === item.control)) {
      throw invalid(`${item.code} is not an evidence item of ${item.control}.`);
    }
  }
}

/** Whether a link source exists in the workspace. */
async function sourceExists(tx: DbTx, workspaceId: string, kind: LinkSourceKind, id: string) {
  switch (kind) {
    case "vendor_finding":
      return (await tx.orm.public.VendorFinding.where({ workspaceId, id }).first()) !== null;
    case "vendor_requirement":
      return (await tx.orm.public.VendorRequirement.where({ workspaceId, id }).first()) !== null;
    case "pentest_finding":
      return pentestFindingExists(tx, workspaceId, id);
  }
}

const LINK_SOURCE_NAMES = {
  vendor_finding: "finding",
  vendor_requirement: "requirement",
  pentest_finding: "pentest finding",
} as const satisfies Record<LinkSourceKind, string>;

/** Replaces a source's member links with `input.links`, and records the change. */
export async function updateLinksIn(
  { tx, caller, now, run, event }: WriteCtx,
  input: ControlLinksInput,
) {
  const { workspaceId } = caller;

  if (!(await sourceExists(tx, workspaceId, input.source_kind, input.source_id))) {
    throw notFound(LINK_SOURCE_NAMES[input.source_kind]);
  }

  await checkLinkTargets(tx, run, workspaceId, input);

  const { links } = LINK_ADAPTERS[input.source_kind];

  const fallback =
    links.by === "jev" && links.fallback
      ? { scfControlId: links.fallback, evidenceCode: links.fallbackEvidenceCode }
      : null;

  const changed = await run(
    writeMemberLinks(
      tx,
      { workspaceId, now, emit: event },
      input.source_kind,
      input.source_id,
      input.links.map((link) => ({
        scfControlId: link.scf_control_id,
        evidenceCode: link.evidence_code,
      })),
      fallback,
    ),
  );

  if (changed) {
    await event({
      type: "control_link.changed",
      subjectId: input.source_id,
      payload: { sourceKind: input.source_kind },
    });
  }
}
