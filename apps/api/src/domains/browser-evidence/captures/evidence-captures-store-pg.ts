import { canonicalJson } from "@comp/core/evidence-capture";
import { storeCall } from "../../../platform/failures.ts";
import { notFound } from "../../compliance/context.ts";
import { type ComplianceDeps, complianceRead, roleIn } from "../../compliance/context-pg.ts";
import type { EvidenceCapturesStoreService } from "./evidence-captures-store.ts";

/** The Postgres adapter of `EvidenceCapturesStore` (ADR 0062). */
export function pgEvidenceCapturesStore(deps: ComplianceDeps): EvidenceCapturesStoreService {
  const read = complianceRead(deps);

  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "evidenceCaptures.isMember",
        async () => (await deps.db.transaction((tx) => roleIn(tx, workspaceId, userId))) !== null,
      ),
    captureContext: (workspaceId, evidenceId, userId) =>
      storeCall("evidenceCaptures.captureContext", () =>
        deps.db.transaction(async (tx) => {
          const evidence =
            evidenceId === null
              ? null
              : await tx.orm.public.Evidence.where({ workspaceId, id: evidenceId }).first();

          const user = userId ? await tx.orm.public.User.where({ id: userId }).first() : null;

          return {
            evidenceFound: evidenceId === null || evidence !== null,
            memberName: user?.name ?? null,
          };
        }),
      ),
    insert: (row) =>
      storeCall("evidenceCaptures.insert", async () => {
        await deps.db.transaction(async (tx) => {
          await tx.orm.public.EvidenceCapture.create({
            ...row,
            manifest: JSON.parse(canonicalJson(row.manifest)),
          });
        });
      }),
    row: (actor, label, id) =>
      read(actor, label, async ({ tx, caller }) => {
        const row = await tx.orm.public.EvidenceCapture.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!row) throw notFound("capture");

        return row;
      }),
    putFile: (key, file) => storeCall("evidenceCaptures.putFile", () => deps.files.put(key, file)),
    readFile: (key) => storeCall("evidenceCaptures.readFile", () => deps.files.read(key)),
  };
}
