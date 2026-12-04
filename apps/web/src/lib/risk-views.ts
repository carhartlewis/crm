import { parseAsStringLiteral } from "nuqs";

/** The Risks page's views: the register, and the pentests that raise risks (spec 9.2). */
export const RISK_VIEWS = ["risks", "pentests"] as const;

export type RiskView = (typeof RISK_VIEWS)[number];

/**
 * `?view=` on Risks, linkable and back-button safe. The register is the default and stays out
 * of the URL; switching views is a new history entry.
 */
export const riskViewParser = parseAsStringLiteral(RISK_VIEWS)
  .withDefault("risks")
  .withOptions({ history: "push", clearOnDefault: true });
