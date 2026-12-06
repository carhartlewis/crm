import type { ComplianceDeps } from "../compliance/context-pg.ts";
import type { PoliciesStoreService } from "./policies-store.ts";
import { pgPolicyDrafting } from "./policy-drafting-pg.ts";
import { pgPolicyRecords } from "./policy-records-pg.ts";
import { pgPolicyVersions } from "./policy-versions-pg.ts";

/** The Postgres adapter of `PoliciesStore`: each call is one compliance transaction. */
export function pgPoliciesStore(deps: ComplianceDeps): PoliciesStoreService {
  return { ...pgPolicyRecords(deps), ...pgPolicyVersions(deps), ...pgPolicyDrafting(deps) };
}
