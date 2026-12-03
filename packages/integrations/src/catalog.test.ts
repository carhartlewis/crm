import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  customConnectorIdOf,
  customIntegrationId,
  DEFAULT_SCAN_INTERVAL_MINUTES,
  integrationById,
  integrationForDomain,
  integrations,
  isMcpIntegration,
  isScanInterval,
  SCAN_INTERVAL_CHOICES,
  scanCapability,
  toolsCapability,
} from "./catalog.ts";
import { customIntegration } from "./custom.ts";
import { IntegrationSchema } from "./schema.ts";

const decode = Schema.decodeUnknownResult(IntegrationSchema);

describe("integration catalog", () => {
  test("every entry decodes", () => {
    for (const entry of integrations) {
      const decoded = decode(entry);

      expect(Result.isSuccess(decoded) ? null : `${entry.id}: ${String(decoded.failure)}`).toBe(
        null,
      );
    }
  });

  test("ids and domains are unique", () => {
    expect(new Set(integrations.map((entry) => entry.id)).size).toBe(integrations.length);
    expect(new Set(integrations.map((entry) => entry.domain)).size).toBe(integrations.length);
  });

  test("every scan capability has a provider and a default interval", () => {
    const scans = integrations.flatMap((entry) => {
      const scan = scanCapability(entry);

      return scan ? [scan] : [];
    });

    expect(scans.length).toBeGreaterThan(0);

    for (const scan of scans) {
      expect(scan.provider).toBeTruthy();
      expect(scan.defaultIntervalMinutes).toBe(DEFAULT_SCAN_INTERVAL_MINUTES);
      expect(isScanInterval(scan.defaultIntervalMinutes)).toBe(true);
    }
  });

  test("every entry has at most one capability of each kind", () => {
    for (const entry of integrations) {
      const kinds = entry.capabilities.map((capability) => capability.kind);

      expect(new Set(kinds).size).toBe(kinds.length);
    }
  });

  test("MCP entries have MCP tools, and only workspace entries scan", () => {
    for (const entry of integrations) {
      if (isMcpIntegration(entry)) {
        expect(toolsCapability(entry)).toEqual({ kind: "tools", source: "mcp" });
      }

      if (scanCapability(entry)) expect(entry.audience).toBe("workspace");
    }
  });

  test("only the work trackers are workspace MCP entries", () => {
    const workspaceMcp = integrations.filter(
      (entry) => isMcpIntegration(entry) && entry.audience === "workspace",
    );

    expect(workspaceMcp.map((entry) => entry.id).toSorted()).toEqual(["jira", "linear"]);
  });

  test("phase 2 adds AWS, Google Workspace and Slack as workspace entries", () => {
    expect(integrationById("aws")).toMatchObject({
      audience: "workspace",
      connect: { kind: "aws-role" },
    });
    expect(scanCapability(integrationById("aws")!)).toMatchObject({ provider: "aws" });
    expect(integrationById("google-workspace")).toMatchObject({
      audience: "workspace",
      connect: { kind: "oauth", client: "google-admin" },
    });
    expect(toolsCapability(integrationById("google-workspace")!)).toMatchObject({
      source: "native",
    });
    expect(integrationById("slack")).toMatchObject({
      audience: "workspace",
      connect: { kind: "oauth", client: "slack" },
    });
  });

  test("phase 3 adds the scan providers, Okta, GitHub, Jira and Linear as workspace entries", () => {
    const scans = {
      gcp: { provider: "gcp", base: "python" },
      azure: { provider: "azure", base: "powershell" },
      m365: { provider: "m365", base: "powershell" },
      github: { provider: "github", base: "python" },
    } as const;

    for (const [id, scan] of Object.entries(scans)) {
      const entry = integrationById(id);

      expect(entry?.audience).toBe("workspace");
      expect(entry?.connect.kind).toBe("api-key");
      expect(entry && scanCapability(entry)).toMatchObject(scan);
    }

    expect(scanCapability(integrationById("aws")!)).toMatchObject({ base: "python" });

    for (const id of ["okta", "github"] as const) {
      expect(toolsCapability(integrationById(id)!)).toEqual({
        kind: "tools",
        source: "native",
        module: id,
      });
    }

    expect(integrationById("okta")).toMatchObject({
      audience: "workspace",
      connect: { kind: "api-key" },
    });
    expect(integrationById("jira")).toMatchObject({
      audience: "workspace",
      connect: { kind: "mcp-oauth", mcpUrl: "https://mcp.atlassian.com/v1/mcp" },
    });
    expect(integrationById("linear")).toMatchObject({
      audience: "workspace",
      connect: { kind: "mcp-oauth", mcpUrl: "https://mcp.linear.app/mcp" },
    });
    expect(integrationForDomain("linear.app")?.id).toBe("linear");
  });

  test("api-key entries mark exactly their secrets", () => {
    for (const entry of integrations) {
      if (entry.connect.kind !== "api-key") continue;

      expect(entry.connect.fields.some((field) => field.secret)).toBe(true);
      expect(new Set(entry.connect.fields.map((field) => field.key)).size).toBe(
        entry.connect.fields.length,
      );
    }
  });

  test("the old fake ids are gone", () => {
    expect(integrationById("@native/slack")).toBeUndefined();
    expect(integrationById("google-mail")).toBeUndefined();
  });

  test("a vendor's domain finds its entry", () => {
    expect(integrationForDomain("Granola.ai")?.id).toBe("granola");
    expect(integrationForDomain("t3.codes")).toBeUndefined();
  });

  test("scan intervals stay within 1 hour and 30 days", () => {
    for (const minutes of SCAN_INTERVAL_CHOICES) expect(isScanInterval(minutes)).toBe(true);

    expect(isScanInterval(59)).toBe(false);
    expect(isScanInterval(43_201)).toBe(false);
    expect(isScanInterval(90.5)).toBe(false);
  });

  test("custom connectors are custom:<id> integrations", () => {
    expect(customIntegrationId("ccn_1")).toBe("custom:ccn_1");
    expect(customConnectorIdOf("custom:ccn_1")).toBe("ccn_1");
    expect(customConnectorIdOf("granola")).toBeNull();
    expect(customConnectorIdOf("custom:")).toBeNull();
  });

  test("a custom connector decodes as an entry", () => {
    const entry = customIntegration({
      key: "linear",
      name: "Linear",
      mcpUrl: "https://mcp.linear.app/mcp",
    });

    expect(Result.isSuccess(decode(entry))).toBe(true);
  });
});
