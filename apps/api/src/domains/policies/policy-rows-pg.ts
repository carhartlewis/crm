import { notFound } from "../compliance/context.ts";
import type { WriteCtx } from "../compliance/context-pg.ts";
import { pgSourceReaders } from "../hub/sources-pg.ts";
import { refreshSource } from "../hub/writers/signals-pg.ts";

/** The policy rows every policy write reads first, and the signal refresh after a change. */

export async function refreshPolicySignals(ctx: WriteCtx, policyId: string) {
  await ctx.run(
    refreshSource(
      ctx.tx,
      { workspaceId: ctx.caller.workspaceId, now: ctx.now, emit: ctx.event },
      pgSourceReaders(() => ctx.now),
      "policy",
      policyId,
    ),
  );
}

/** The caller's workspace's policy, or a refusal. */
export async function policyOf(ctx: Pick<WriteCtx, "tx" | "caller">, id: string) {
  const policy = await ctx.tx.orm.public.Policy.where({
    workspaceId: ctx.caller.workspaceId,
    id,
  }).first();

  if (!policy) throw notFound("policy");

  return policy;
}

/** One version of the policy, or a refusal. */
export async function versionOf(
  ctx: Pick<WriteCtx, "tx" | "caller">,
  policyId: string,
  id: string,
) {
  const version = await ctx.tx.orm.public.PolicyVersion.where({
    workspaceId: ctx.caller.workspaceId,
    policyId,
    id,
  }).first();

  if (!version) throw notFound("policy version");

  return version;
}
