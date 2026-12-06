import { invalid } from "../compliance/context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "../compliance/context-pg.ts";
import type { PoliciesStoreService } from "./policies-store.ts";
import { policyOf, versionOf } from "./policy-rows-pg.ts";

/** Editing a policy's text together (spec 4.6): the shared working copy. */
export function pgPolicyDrafting(
  deps: ComplianceDeps,
): Pick<PoliciesStoreService, "workingCopy" | "saveWorkingCopy"> {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    workingCopy: (actor, policyId, base) =>
      read(actor, "read policy working copy", async (ctx) => {
        await policyOf(ctx, policyId);

        return (
          (await ctx.tx.orm.public.PolicyWorkingCopy.where({ policyId, base })
            .select("body", "revision")
            .first()) ?? { body: null, revision: 0 }
        );
      }),
    saveWorkingCopy: (actor, policyId, base, input) =>
      write(actor, "save policy working copy", async (ctx) => {
        const policy = await policyOf(ctx, policyId);

        if (policy.status === "archived") throw invalid("This policy is archived.");

        if (base !== "new") await versionOf(ctx, policyId, base);
        await ctx.tx.execute(
          ctx.tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${policyId},0))`
            .affectedCount()
            .build(),
        );
        const copies = ctx.tx.orm.public.PolicyWorkingCopy;
        const current = await copies.where({ policyId, base }).first();

        if ((current?.revision ?? 0) !== input.revision)
          throw invalid(
            "Someone else edited this working copy. Save your text as a separate version.",
          );
        const values = { body: input.body, revision: input.revision + 1 };

        if (current) await copies.where({ policyId, base }).update(values);
        else await copies.create({ policyId, base, ...values });
      }),
  };
}
