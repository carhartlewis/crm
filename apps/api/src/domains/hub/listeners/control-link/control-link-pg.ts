import { LINK_ADAPTERS } from "@comp/compliance/adapters";
import type { LinkSourceKind } from "@comp/core/compliance";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { linkSourceReaders } from "../../../vendors/vendor-findings-sources-pg.ts";
import type { CandidateControl } from "./candidates.ts";

/** What `control-link` reads: the release, its controls and their ERL items, and each source. */

/**
 * The release whose controls a workspace links to: the release of its newest active catalog
 * framework, else the newest. A custom framework has no release (ADR 0067).
 */
export const workspaceRelease = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.controlLink.workspaceRelease", async () => {
    const framework = await tx.orm.public.Framework.where({
      workspaceId,
      status: "active",
      source: "catalog",
    })
      .select("releaseId")
      .orderBy((row) => row.adoptedAt.desc())
      .first();

    if (framework?.releaseId) return framework.releaseId;

    const release = await tx.orm.public.ScfRelease.where({ status: "published" })
      .orderBy((row) => row.publishedAt.desc({ nulls: "last" }))
      .select("id")
      .first();

    return release?.id ?? null;
  });

/** Every SCF control of a release, in id order. */
export const catalogOf = (tx: DbTx, releaseId: string) =>
  storeCall("hub.controlLink.catalog", () =>
    tx.orm.public.ScfControl.where({ releaseId })
      .select("id", "name", "description")
      .orderBy((row) => row.id.asc())
      .all(),
  );

/** The ERL items of some controls of a release, by control. */
export const evidenceOf = (tx: DbTx, releaseId: string, controlIds: readonly string[]) =>
  storeCall("hub.controlLink.evidence", async () => {
    if (controlIds.length === 0) return new Map<string, CandidateControl["evidence"]>();

    const links = await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
      .where((row) => row.controlId.in([...controlIds]))
      .select("erlId", "controlId")
      .all();

    const requests =
      links.length === 0
        ? []
        : await tx.orm.public.ScfEvidenceRequest.where({ releaseId })
            .where((row) => row.id.in([...new Set(links.map((link) => link.erlId))]))
            .select("id", "artifact")
            .all();

    const byId = new Map(requests.map((request) => [request.id, request]));
    const map = new Map<string, { id: string; artifact: string }[]>();

    for (const link of links.toSorted((a, b) => a.erlId.localeCompare(b.erlId))) {
      const request = byId.get(link.erlId);

      if (!request) continue;

      map.set(link.controlId, [...(map.get(link.controlId) ?? []), request]);
    }

    return map;
  });

/** What Jev reads about a source and the key its answer is kept under; null when it is gone. */
export const linkInput = (tx: DbTx, workspaceId: string, kind: LinkSourceKind, sourceId: string) =>
  storeCall(
    "hub.controlLink.linkInput",
    async (): Promise<{ readonly key: string; readonly text: string } | null> => {
      switch (kind) {
        case "vendor_finding": {
          const { links } = LINK_ADAPTERS.vendor_finding;
          const state = await linkSourceReaders.vendor_finding.read(tx, workspaceId, sourceId);

          return state && links.by === "jev"
            ? { key: links.linkKey(state), text: links.linkText(state) }
            : null;
        }

        case "vendor_requirement": {
          const { links } = LINK_ADAPTERS.vendor_requirement;
          const state = await linkSourceReaders.vendor_requirement.read(tx, workspaceId, sourceId);

          return state && links.by === "jev"
            ? { key: links.linkKey(state), text: links.linkText(state) }
            : null;
        }

        case "pentest_finding": {
          const { links } = LINK_ADAPTERS.pentest_finding;
          const state = await linkSourceReaders.pentest_finding.read(tx, workspaceId, sourceId);

          return state && links.by === "jev"
            ? { key: links.linkKey(state), text: links.linkText(state) }
            : null;
        }
      }
    },
  );
