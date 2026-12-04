import { Schema } from "effect";
import {
  INTEGRATION_AUDIENCES,
  NATIVE_TOOL_MODULES,
  OAUTH_CLIENTS,
  SCAN_INTERVAL_MAX_MINUTES,
  SCAN_BASES,
  SCAN_INTERVAL_MIN_MINUTES,
  SCAN_PROVIDERS,
} from "./catalog.ts";

/**
 * The catalog entry as a schema (`@comp/integrations/schema`), for the catalog's own tests and
 * for code that reads an entry from outside the catalog. Kept apart from `catalog.ts`, so the
 * browser's catalog stays plain data.
 */

const Id = Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/));

const NonEmpty = Schema.String.check(Schema.isMinLength(1));

const Https = Schema.String.check(Schema.isPattern(/^https:\/\/[^\s/]+\.[^\s/]+(?:\/\S*)?$/));

const Domain = Schema.String.check(Schema.isPattern(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/));

export const ConnectMethodSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("mcp-oauth"), mcpUrl: Https }),
  Schema.Struct({
    kind: Schema.Literal("oauth"),
    client: Schema.Literals(OAUTH_CLIENTS),
    authorizeUrl: Https,
    tokenUrl: Https,
    scopes: Schema.Array(NonEmpty).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({ kind: Schema.Literal("aws-role") }),
  Schema.Struct({
    kind: Schema.Literal("api-key"),
    fields: Schema.Array(
      Schema.Struct({
        key: Schema.String.check(Schema.isPattern(/^[a-z][a-zA-Z0-9]*$/)),
        label: NonEmpty,
        secret: Schema.Boolean,
      }),
    ).check(Schema.isMinLength(1)),
  }),
]);

export const CapabilitySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("tools"), source: Schema.Literal("mcp") }),
  Schema.Struct({
    kind: Schema.Literal("tools"),
    source: Schema.Literal("native"),
    module: Schema.Literals(NATIVE_TOOL_MODULES),
  }),
  Schema.Struct({
    kind: Schema.Literal("scan"),
    scanner: Schema.Literal("prowler"),
    provider: Schema.Literals(SCAN_PROVIDERS),
    base: Schema.Literals(SCAN_BASES),
    defaultIntervalMinutes: Schema.Int.check(
      Schema.isBetween({ minimum: SCAN_INTERVAL_MIN_MINUTES, maximum: SCAN_INTERVAL_MAX_MINUTES }),
    ),
  }),
]);

export const IntegrationSchema = Schema.Struct({
  id: Id,
  name: NonEmpty,
  domain: Domain,
  summary: NonEmpty,
  description: NonEmpty,
  audience: Schema.Literals(INTEGRATION_AUDIENCES),
  connect: ConnectMethodSchema,
  capabilities: Schema.Array(CapabilitySchema).check(Schema.isMinLength(1)),
});
