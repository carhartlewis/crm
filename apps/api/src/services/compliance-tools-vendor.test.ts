import { describe, expect, test } from "bun:test";
import { callKind } from "@comp/core/chat";
import { Effect } from "effect";
import { vendorFindingTools } from "./compliance-tools-vendor.ts";
import type { ScansService } from "./scans/Scans.ts";
import type { SetFindingStatusInput, VendorFindingsService } from "./vendor-findings.ts";

const statusCalls: SetFindingStatusInput[] = [];
const scanCalls: string[] = [];

const findings: VendorFindingsService = {
  list: () => Effect.succeed([]),
  get: () => Effect.die("not under test"),
  setStatus: (_actor, _id, input) => {
    statusCalls.push(input);

    return Effect.succeed({ txid: 1 });
  },
  updateLinks: () => Effect.succeed({ txid: 1 }),
};

const scans: ScansService = {
  enqueue: async () => ({ scanId: "vsc_1", active: false, txid: 1 }),
  scanNow: (_actor, connectionId) => {
    scanCalls.push(connectionId);

    return Effect.succeed({ scan_id: "vsc_1", active: false, txid: 1 });
  },
};

const caller = (origin: "chat" | "workflow") => ({
  userId: "usr_1",
  workspaceId: "wsp_1",
  origin,
});

const byName = (origin: "chat" | "workflow") =>
  new Map(
    vendorFindingTools({ findings, scans }, caller(origin)).map((entry) => [
      entry.tool.name,
      entry,
    ]),
  );

describe("vendor finding tools (spec 11)", () => {
  test("honest annotations: the list reads, a scan writes, a status change is destructive", () => {
    const tools = byName("chat");

    expect(tools.get("comp__list_vendor_findings")?.tool.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(tools.get("comp__scan_vendor")?.tool.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(tools.get("comp__set_vendor_finding_status")?.tool.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(
      callKind(
        "comp__list_vendor_findings",
        tools.get("comp__list_vendor_findings")?.tool.annotations,
      ),
    ).toBe("read");
    expect(
      callKind(
        "comp__set_vendor_finding_status",
        tools.get("comp__set_vendor_finding_status")?.tool.annotations,
      ),
    ).toBe("risky");
  });

  test("Scan now goes to the scans; wont_fix with an acceptance makes its id", async () => {
    const tools = byName("chat");

    await tools.get("comp__scan_vendor")?.call({ connection_id: "cnx_1" });
    expect(scanCalls).toEqual(["cnx_1"]);

    await tools.get("comp__set_vendor_finding_status")?.call({
      finding_id: "vfd_1",
      status: "wont_fix",
      acceptance: { expires_at: "2027-01-01", residual_likelihood: 2, residual_impact: 2 },
    });

    expect(statusCalls.at(-1)?.acceptance?.id).toMatch(/^rac_/);
  });

  test("a workflow step cannot send an acceptance", async () => {
    const result = await byName("workflow")
      .get("comp__set_vendor_finding_status")
      ?.call({
        finding_id: "vfd_1",
        status: "wont_fix",
        acceptance: { expires_at: "2027-01-01", residual_likelihood: 2, residual_impact: 2 },
      });

    expect(result?.isError).toBe(true);
  });
});
