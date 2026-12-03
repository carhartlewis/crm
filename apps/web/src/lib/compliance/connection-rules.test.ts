import { describe, expect, test } from "bun:test";
import { integrationById } from "@comp/integrations";
import { connectionPatch, type Connection } from "../connections.ts";
import {
  activeScan,
  canConnect,
  connectionPermissions,
  connectionsOfVendor,
  connectionStat,
  connectLabel,
  entryOf,
  intervalChoices,
  intervalLabel,
  lastScan,
  nextScan,
  roleArnError,
  showConnect,
  untilTime,
  vendorConnectionState,
} from "./connection-rules.ts";
import type { VendorScan } from "./rows.ts";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const HOUR = 3_600_000;

const owner = { userId: "usr_owner", manager: true };
const member = { userId: "usr_member", manager: false };

const aws = integrationById("aws");
const granola = integrationById("granola");

const connection = (overrides: Partial<Connection> = {}): Connection => ({
  id: "cnx_1",
  workspace_id: "ws",
  vendor_id: "vnd_aws",
  user_id: null,
  integration: "aws",
  key: "aws",
  account_key: "123456789012",
  access: "read",
  status: "active",
  last_error: null,
  scan_interval_minutes: 1440,
  next_scan_at: new Date(NOW + 3 * HOUR).toISOString(),
  last_scan_at: new Date(NOW - 2 * HOUR).toISOString(),
  connected_by_id: "usr_owner",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

const scan = (overrides: Partial<VendorScan>): VendorScan => ({
  id: "vsc_1",
  workspace_id: "ws",
  vendor_id: "vnd_aws",
  connection_id: "cnx_1",
  trigger: "schedule",
  status: "done",
  coverage: "full",
  found: 0,
  reopened: 0,
  fixed: 0,
  leased_until: null,
  error_code: null,
  error: null,
  created_at: "2026-12-03T08:00:00Z",
  started_at: "2026-12-03T08:00:00Z",
  finished_at: "2026-12-03T08:30:00Z",
  ...overrides,
});

describe("the vendor's catalog entry (spec 9.1.2)", () => {
  test("a vendor with no integration, such as T3 Code, has no entry and no Connect", () => {
    expect(entryOf(null, [])).toBeUndefined();
    expect(showConnect(entryOf(null, []), [], owner)).toBe(false);
  });

  test("a catalog id names its entry; an unknown id names none", () => {
    expect(entryOf("aws", [])?.name).toBe("AWS");
    expect(entryOf("not-an-app", [])).toBeUndefined();
  });

  test("a custom connector is an MCP entry with its `custom:` id and its picked audience", () => {
    const acme = {
      id: "cco_1",
      key: "acme",
      name: "Acme",
      mcp_url: "https://mcp.acme.dev/mcp",
      audience: "personal",
    };

    const entry = entryOf("custom:cco_1", [acme]);

    expect(entry?.id).toBe("custom:cco_1");
    expect(entry?.audience).toBe("personal");
    expect(entry?.connect.kind).toBe("mcp-oauth");
    expect(entryOf("custom:cco_1", [{ ...acme, audience: "workspace" }])?.audience).toBe(
      "workspace",
    );
    expect(entryOf("custom:gone", [])).toBeUndefined();
  });
});

describe("connect rules for each role and audience (spec 9.1.3)", () => {
  test("a workspace entry connects only for owners and admins", () => {
    if (!aws) throw new Error("aws is in the catalog");

    expect(canConnect(aws, owner)).toBe(true);
    expect(canConnect(aws, member)).toBe(false);
    expect(connectLabel(aws)).toBe("Connect");
    expect(showConnect(aws, [], member)).toBe(false);
  });

  test("a personal entry connects for every member, as their own account", () => {
    if (!granola) throw new Error("granola is in the catalog");

    expect(canConnect(granola, member)).toBe(true);
    expect(connectLabel(granola)).toBe("Connect your account");
  });

  test("Connect hides once the connection it would make exists", () => {
    if (!aws || !granola) throw new Error("both are in the catalog");

    expect(showConnect(aws, [connection()], owner)).toBe(false);
    // Another member's personal connection leaves the viewer's own Connect.
    expect(showConnect(granola, [{ user_id: "usr_owner" }], member)).toBe(true);
    expect(showConnect(granola, [{ user_id: "usr_member" }], member)).toBe(false);
  });

  test("a workspace connection: owners and admins manage it, any member scans and sees it", () => {
    expect(connectionPermissions(connection(), aws, owner)).toEqual({
      see: true,
      reconnect: true,
      disconnect: true,
      changeAccess: true,
      changeInterval: true,
      pause: true,
      scanNow: true,
    });

    expect(connectionPermissions(connection(), aws, member)).toEqual({
      see: true,
      reconnect: false,
      disconnect: false,
      changeAccess: false,
      changeInterval: false,
      pause: false,
      scanNow: true,
    });
  });

  test("an entry without a scan has no interval and no Scan now", () => {
    const slack = integrationById("slack");
    const may = connectionPermissions(connection({ integration: "slack" }), slack, owner);

    expect(may.changeInterval).toBe(false);
    expect(may.scanNow).toBe(false);
  });

  test("a personal connection is its member's: access, reconnect, disconnect, no pause", () => {
    const own = connection({ user_id: "usr_member", integration: "granola" });

    expect(connectionPermissions(own, granola, member)).toEqual({
      see: true,
      reconnect: true,
      disconnect: true,
      changeAccess: true,
      changeInterval: false,
      pause: false,
      scanNow: false,
    });

    // Not even an owner sees or changes another member's personal connection.
    expect(connectionPermissions(own, granola, owner).see).toBe(false);
    expect(connectionPermissions(own, granola, owner).disconnect).toBe(false);
  });

  test("the sheet lists the vendor's workspace connections first, then the viewer's own", () => {
    const rows = [
      connection({ id: "cnx_mine", user_id: "usr_member", account_key: "" }),
      connection({ id: "cnx_b", account_key: "222222222222" }),
      connection({ id: "cnx_other", user_id: "usr_owner" }),
      connection({ id: "cnx_a", account_key: "111111111111" }),
      connection({ id: "cnx_elsewhere", vendor_id: "vnd_other" }),
    ];

    expect(connectionsOfVendor(rows, "vnd_aws", "usr_member").map((row) => row.id)).toEqual([
      "cnx_a",
      "cnx_b",
      "cnx_mine",
    ]);
  });
});

describe("connection state in the list and the sheet (spec 4.7)", () => {
  test("empty with no integration, Not connected without a connection", () => {
    expect(vendorConnectionState(null, [])).toBeNull();
    expect(vendorConnectionState("aws", [])).toBe("not_connected");
  });

  test("the state that needs the most attention wins", () => {
    expect(vendorConnectionState("aws", [{ status: "active" }])).toBe("connected");
    expect(vendorConnectionState("aws", [{ status: "paused" }])).toBe("paused");
    expect(vendorConnectionState("aws", [{ status: "active" }, { status: "paused" }])).toBe(
      "connected",
    );
    expect(
      vendorConnectionState("aws", [{ status: "active" }, { status: "needs_reconnect" }]),
    ).toBe("needs_reconnect");
  });

  test("the sheet's stat reads the last scan, or the state that needs attention", () => {
    expect(connectionStat([connection()], NOW)).toBe("Connected · last scan 2h ago");
    expect(connectionStat([connection({ last_scan_at: null })], NOW)).toBe("Connected");
    expect(connectionStat([connection({ status: "needs_reconnect" })], NOW)).toBe(
      "Needs reconnect",
    );
    expect(connectionStat([], NOW)).toBeNull();
  });

  test("a paused connection has no next scan", () => {
    expect(nextScan(connection())).toBe(connection().next_scan_at);
    expect(nextScan(connection({ status: "paused" }))).toBeNull();
    expect(nextScan(connection({ scan_interval_minutes: null }))).toBeNull();
  });

  test("the next scan reads ahead, and due once it has passed", () => {
    expect(untilTime(new Date(NOW + 3 * HOUR).toISOString(), NOW)).toBe("in 3h");
    expect(untilTime(new Date(NOW + 7 * 24 * HOUR).toISOString(), NOW)).toBe("in 7d");
    expect(untilTime(new Date(NOW - HOUR).toISOString(), NOW)).toBe("due");
    expect(untilTime(null, NOW)).toBeNull();
  });
});

describe("scan interval (spec 9.1.5)", () => {
  test("the sheet offers 1 h, 6 h, 12 h, 24 h and 7 d; the default reads 24 h", () => {
    expect(intervalChoices(1440).map((choice) => choice.label)).toEqual([
      "1 h",
      "6 h",
      "12 h",
      "24 h",
      "7 d",
    ]);
    expect(intervalLabel(1440)).toBe("24 h");
  });

  test("an interval set elsewhere is kept as a choice", () => {
    expect(intervalChoices(120).map((choice) => choice.value)).toContain("120");
    expect(intervalLabel(43_200)).toBe("30 d");
  });
});

describe("scans of a connection", () => {
  test("the active scan is the queued, running or importing one", () => {
    const scans = [scan({ id: "vsc_done" }), scan({ id: "vsc_running", status: "running" })];

    expect(activeScan(scans, "cnx_1")?.id).toBe("vsc_running");
    expect(activeScan([scan({})], "cnx_1")).toBeUndefined();
  });

  test("the last scan is the newest finished one, failed ones included", () => {
    const scans = [
      scan({ id: "vsc_old", finished_at: "2026-12-01T08:00:00Z" }),
      scan({ id: "vsc_failed", status: "failed", finished_at: "2026-12-02T08:00:00Z" }),
      scan({ id: "vsc_running", status: "running", finished_at: null }),
      scan({ id: "vsc_elsewhere", connection_id: "cnx_2", finished_at: "2026-12-03T09:00:00Z" }),
    ];

    expect(lastScan(scans, "cnx_1")?.id).toBe("vsc_failed");
  });
});

describe("connection writes", () => {
  test("a patch sends only what changed, and pause as a flag", () => {
    const original = connection();

    expect(connectionPatch({ access: "write" }, original)).toEqual({ access: "write" });
    expect(connectionPatch({ access: "read" }, original)).toEqual({});
    expect(connectionPatch({ scan_interval_minutes: 60 }, original)).toEqual({
      scan_interval_minutes: 60,
    });
    expect(connectionPatch({ status: "paused" }, original)).toEqual({ paused: true });
    expect(connectionPatch({ status: "active" }, connection({ status: "paused" }))).toEqual({
      paused: false,
    });
  });

  test("the role ARN must be an IAM role ARN the API takes", () => {
    expect(roleArnError("")).toBe("Paste the role's ARN");
    expect(roleArnError("arn:aws:iam::123456789012:role/CompAI-VendorAccess-ab12")).toBeUndefined();
    expect(roleArnError("  arn:aws:iam::123456789012:role/audit/Comp  ")).toBeUndefined();
    // The API refuses these, so the form does too.
    expect(roleArnError("arn:aws-us-gov:iam::123456789012:role/Audit")).toBeDefined();
    expect(roleArnError("arn:aws:iam::123456789012:role/Comp/")).toBeDefined();
    expect(roleArnError("arn:aws:iam::123456789012:role/a//b")).toBeDefined();
    expect(roleArnError("arn:aws:iam::1234:role/Short")).toBeDefined();
    expect(roleArnError("arn:aws:iam::123456789012:user/alice")).toBeDefined();
  });
});
