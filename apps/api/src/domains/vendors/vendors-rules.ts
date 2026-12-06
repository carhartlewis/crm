import { VENDOR_FIELDS } from "@comp/core/records";
import { integrations } from "@comp/integrations";
import { fieldValue, invalid } from "../compliance/context.ts";

/**
 * The checks of a vendor's fields (spec 4.7, 9.1.2), with no Effect services. A refusal is a
 * thrown `Refusal`: these run inside a compliance transaction's Promise body.
 */

/** A vendor's domain as a bare host (`acme.com`), or a refusal; null clears it. */
export function vendorDomain(value: string | null | undefined) {
  return fieldValue(VENDOR_FIELDS.domain, value);
}

/** A workspace custom connector as the vendor link reads it. */
export interface ConnectorDomain {
  readonly key: string;
  readonly mcpUrl: string;
}

/** A custom connector's domain: the host of its MCP URL, without `www.`. */
const connectorDomain = (mcpUrl: string) =>
  URL.canParse(mcpUrl) ? new URL(mcpUrl).hostname.replace(/^www\./, "") : null;

/**
 * The integration of a vendor's domain (9.1.2): the catalog entry whose domain equals it, such as
 * `granola` for granola.ai, else the workspace custom connector whose domain equals it; null when
 * there is none.
 */
export function integrationOfDomain(domain: string | null, connectors: readonly ConnectorDomain[]) {
  if (!domain) return null;

  return (
    integrations.find((entry) => entry.domain === domain)?.id ??
    connectors.find((connector) => connectorDomain(connector.mcpUrl) === domain)?.key ??
    null
  );
}

/** A risk score from 1 to 25, or a refusal; undefined stays undefined and null clears. */
export const riskScore = (value: number | null | undefined, field: string) => {
  if (value === undefined || value === null) return value;

  if (!Number.isInteger(value) || value < 1 || value > 25) throw invalid(`${field} is 1 to 25.`);

  return value;
};

/** The kinds of data shared with a vendor: trimmed, unique, at most 50 of 60 characters. */
export const dataShared = (values: readonly string[]) => {
  const codes = [
    ...new Set(values.flatMap((value) => (value.trim() === "" ? [] : [value.trim()]))),
  ];

  if (codes.some((code) => code.length > 60) || codes.length > 50) {
    throw invalid("List at most 50 kinds of data shared.");
  }

  return codes;
};
