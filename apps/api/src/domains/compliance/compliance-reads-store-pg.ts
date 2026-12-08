import type { ComplianceDeps } from "./context-pg.ts";
import { catalogReads } from "./reads/catalog-reads-pg.ts";
import { frameworkReads } from "./reads/framework-reads-pg.ts";
import { recordReads } from "./reads/record-reads-pg.ts";
import { requirementReads } from "./reads/requirement-reads-pg.ts";
import { vendorRiskReads } from "./reads/vendor-risk-reads-pg.ts";

/** The Postgres adapter of `ComplianceReadsStore`: each read is one transaction. */
export const pgComplianceReadsStore = (deps: ComplianceDeps) => ({
  ...frameworkReads(deps),
  ...requirementReads(deps),
  ...catalogReads(deps),
  ...recordReads(deps),
  ...vendorRiskReads(deps),
});
