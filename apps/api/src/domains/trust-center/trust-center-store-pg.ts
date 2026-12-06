import type { TrustCenterState } from "@comp/core/api";
import { isOneOf, TRUST_CLAIM_REASONS } from "@comp/core/compliance";
import { Option } from "effect";
import { invalid, requireManager } from "../compliance/context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "../compliance/context-pg.ts";
import { publishTrustContent } from "../hub/writers/trust-pg.ts";
import { storeCall } from "../../platform/failures.ts";
import { decodeTrustContent } from "./content.ts";
import { readTrustContent } from "./content-pg.ts";
import type { TrustCenterStoreService } from "./trust-center-store.ts";

/**
 * The Postgres adapter of `TrustCenterStore`: each call is one compliance transaction. The hub's
 * trust writer is an effect, which `ctx.run` runs inside the publishing transaction.
 */

const iso = (date: Date | null) => (date ? date.toISOString() : null);

const NEVER_PUBLISHED: TrustCenterState = {
  status: "never_published",
  revision: 0,
  published_at: null,
  published_by_id: null,
  withdrawn_at: null,
  stale_at: null,
  live: null,
};

export function pgTrustCenterStore(deps: ComplianceDeps): TrustCenterStoreService {
  const read = complianceRead(deps);
  const write = complianceWrite(deps);

  return {
    state: (actor) =>
      read(actor, "read trust center", async ({ tx, caller }) => {
        const row = await tx.orm.public.TrustCenter.where({ workspaceId: caller.workspaceId })
          .select(
            "status",
            "revision",
            "content",
            "publishedAt",
            "publishedById",
            "withdrawnAt",
            "staleAt",
          )
          .first();

        if (!row) return NEVER_PUBLISHED;

        return {
          status: row.status === "withdrawn" ? "withdrawn" : "published",
          revision: row.revision,
          published_at: iso(row.publishedAt),
          published_by_id: row.publishedById,
          withdrawn_at: iso(row.withdrawnAt),
          stale_at: iso(row.staleAt),
          live:
            row.status === "published" ? Option.getOrNull(decodeTrustContent(row.content)) : null,
        };
      }),

    claims: (actor, query) =>
      read(actor, "list trust claims", async ({ tx, caller }) => {
        let rows = tx.orm.public.TrustClaim.where({ workspaceId: caller.workspaceId });

        if (query.framework_id !== undefined)
          rows = rows.where({ frameworkId: query.framework_id });

        if (query.eligible !== undefined)
          rows = rows.where({ eligible: query.eligible === "true" });

        const claims = await rows
          .orderBy((row) => row.id.asc())
          .select(
            "id",
            "workspaceId",
            "frameworkId",
            "controlId",
            "eligible",
            "reason",
            "updatedAt",
          )
          .all();

        return claims.flatMap((claim) =>
          isOneOf(TRUST_CLAIM_REASONS, claim.reason)
            ? [
                {
                  id: claim.id,
                  workspace_id: claim.workspaceId,
                  framework_id: claim.frameworkId,
                  control_id: claim.controlId,
                  eligible: claim.eligible,
                  reason: claim.reason,
                  updated_at: claim.updatedAt.toISOString(),
                },
              ]
            : [],
        );
      }),

    content: (actor) =>
      read(actor, "read trust center content", ({ tx, caller }) =>
        readTrustContent(tx, caller.workspaceId),
      ),

    publish: (actor) =>
      write(actor, "publish trust center", async ({ tx, caller, now, event, run }) => {
        requireManager(caller, "publish the trust center");

        const workspaceId = caller.workspaceId;
        const site = tx.orm.public.TrustCenter;
        let revision = 0;

        await run(
          publishTrustContent(tx, { workspaceId, now, emit: event }, (content) =>
            storeCall("trustCenter.publish", async () => {
              const current = await site.where({ workspaceId }).select("revision").first();

              revision = (current?.revision ?? 0) + 1;

              const published = {
                status: "published",
                revision,
                content,
                publishedAt: now,
                publishedById: caller.userId,
                withdrawnAt: null,
                updatedAt: now,
              };

              if (current) {
                await site.where({ workspaceId }).update(published);
              } else {
                await site.create({ workspaceId, ...published });
              }
            }),
          ),
        );

        return revision;
      }),

    withdraw: (actor) =>
      write(actor, "withdraw trust center", async ({ tx, caller, now }) => {
        requireManager(caller, "withdraw the trust center");

        const workspaceId = caller.workspaceId;

        const current = await tx.orm.public.TrustCenter.where({ workspaceId })
          .select("status")
          .first();

        if (!current) throw invalid("The trust center has not been published.");

        if (current.status === "withdrawn") return;

        await tx.orm.public.TrustCenter.where({ workspaceId }).update({
          status: "withdrawn",
          withdrawnAt: now,
          updatedAt: now,
        });
      }),
  };
}
