import type { TrustCenterContent, TrustCenterState, TrustClaimInfo } from "@comp/core/api";
import { isOneOf, TRUST_CLAIM_REASONS } from "@comp/core/compliance";
import { Context, Effect, Layer, Option } from "effect";
import { ComplianceKit } from "../compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  invalid,
  requireManager,
  txidOf,
} from "../compliance/context.ts";
import { publishTrustContent } from "../hub/writers/trust.ts";
import type { Actor } from "../record-writes.ts";
import { decodeTrustContent, readTrustContent } from "./content.ts";

/**
 * The trust center (spec 9.7, 11, 12). Any member reads the publish state, the claims and the
 * content that publishing now would show. Owners and admins publish, which copies that content
 * into `trust_center.content`: the record of which claims, subprocessors and policies the site
 * shows, which `trust-claims` compares with to mark the site stale and to tell a lost claim.
 * Publishing syncs the claims under the trust lock first (`publishTrustContent`), so it never
 * copies claims that a sync is halfway through or has not run for yet.
 * The public site itself is its own spec.
 */

export interface ListClaimsQuery {
  readonly framework_id?: string | undefined;
  readonly eligible?: "true" | "false" | undefined;
}

export interface TrustCenterService {
  readonly state: (actor: Actor) => Effect.Effect<TrustCenterState, ComplianceError>;
  readonly claims: (
    actor: Actor,
    query: ListClaimsQuery,
  ) => Effect.Effect<readonly TrustClaimInfo[], ComplianceError>;
  readonly content: (actor: Actor) => Effect.Effect<TrustCenterContent, ComplianceError>;
  readonly publish: (
    actor: Actor,
  ) => Effect.Effect<{ readonly revision: number; readonly txid: number }, ComplianceError>;
  readonly withdraw: (actor: Actor) => Effect.Effect<{ readonly txid: number }, ComplianceError>;
}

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

export function makeTrustCenter(deps: ComplianceDeps): TrustCenterService {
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
      write(actor, "publish trust center", async ({ tx, caller, now, event }) => {
        requireManager(caller, "publish the trust center");

        const workspaceId = caller.workspaceId;
        const site = tx.orm.public.TrustCenter;
        let revision = 0;

        await publishTrustContent(tx, { workspaceId, now, emit: event }, async (content) => {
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
        });

        return revision;
      }).pipe(Effect.map((written) => ({ revision: written.result, txid: written.txid }))),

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
      }).pipe(Effect.map(txidOf)),
  };
}

export class TrustCenter extends Context.Service<TrustCenter, TrustCenterService>()(
  "@comp/api/services/trust-center/TrustCenter",
) {
  static readonly layer = Layer.effect(
    TrustCenter,
    Effect.gen(function* () {
      return makeTrustCenter(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
