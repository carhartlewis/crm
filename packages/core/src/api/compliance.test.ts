import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { HttpApi } from "effect/http-api";
import {
  CompApi,
  COMPLIANCE_GROUPS,
  DeviceAgentApi,
  DeviceAgentAuthentication,
  DeviceCheckIn,
  PHASE_4_GROUPS,
} from "./index.ts";

describe("compliance API groups", () => {
  test("join one API with no clashing endpoint", () => {
    const api = HttpApi.make("compliance")
      .add(...COMPLIANCE_GROUPS)
      .prefix("/api");

    const routes: string[] = [];

    for (const group of Object.values(api.groups)) {
      for (const endpoint of Object.values(group.endpoints)) {
        routes.push(`${endpoint.method} ${endpoint.path}`);
      }
    }

    expect(new Set(routes).size).toBe(routes.length);
    expect(routes).toContain("POST /api/frameworks");
    expect(routes).toContain("GET /api/controls/:id");
    expect(routes).toContain("POST /api/risk-acceptances/:id/revoke");
  });
});

describe("CompApi", () => {
  test("serves the vendor integration endpoints with no clashing endpoint", () => {
    const routes: string[] = [];

    for (const group of Object.values(CompApi.groups)) {
      for (const endpoint of Object.values(group.endpoints)) {
        routes.push(`${endpoint.method} ${endpoint.path}`);
      }
    }

    expect(new Set(routes).size).toBe(routes.length);

    for (const route of [
      "POST /api/vendors/:id/connect",
      "POST /api/connections",
      "POST /api/connections/:id/complete",
      "PATCH /api/connections/:id",
      "DELETE /api/connections/:id",
      "POST /api/connections/:id/scan",
      "PATCH /api/vendor-findings/:id",
      "PATCH /api/control-links",
      "PATCH /api/vendor-documents/:id",
      "GET /api/connections/catalog",
      "DELETE /api/connections/custom/:id",
    ]) {
      expect(routes).toContain(route);
    }

    expect(routes).not.toContain("POST /api/connections/:integration/authorize");
  });
});

describe("phase 3 endpoints", () => {
  test("are served by CompApi with no clashing endpoint", () => {
    const routes: string[] = [];

    for (const group of Object.values(CompApi.groups)) {
      for (const endpoint of Object.values(group.endpoints)) {
        routes.push(`${endpoint.method} ${endpoint.path}`);
      }
    }

    expect(new Set(routes).size).toBe(routes.length);

    for (const route of [
      "GET /api/pentest-runs",
      "POST /api/pentest-runs",
      "POST /api/pentest-runs/:id/cancel",
      "GET /api/pentest-runs/:id/report",
      "GET /api/pentest-findings/:id",
      "PATCH /api/pentest-findings/:id",
      "POST /api/pentest-findings/:id/retest",
      "POST /api/policies/:id/versions",
      "POST /api/policies/:id/decline",
    ]) {
      expect(routes).toContain(route);
    }
  });
});

describe("phase 4 groups", () => {
  test("join CompApi's groups with no clashing endpoint", () => {
    const api = HttpApi.make("phase-4")
      .add(...PHASE_4_GROUPS)
      .prefix("/api");

    const routes: string[] = [];

    for (const group of [...Object.values(CompApi.groups), ...Object.values(api.groups)]) {
      for (const endpoint of Object.values(group.endpoints)) {
        routes.push(`${endpoint.method} ${endpoint.path}`);
      }
    }

    expect(new Set(routes).size).toBe(routes.length);

    for (const route of [
      "GET /api/devices",
      "POST /api/devices/enrolments",
      "POST /api/devices/:id/remove",
      "POST /api/device-agent/enrolments",
      "POST /api/device-agent/check-ins",
      "GET /api/device-agent/me",
      "GET /api/trust-center",
      "GET /api/trust-center/claims",
      "GET /api/trust-center/content",
      "POST /api/trust-center/publish",
      "POST /api/trust-center/withdraw",
      "GET /api/policy-templates",
      "GET /api/policy-templates/:key",
    ]) {
      expect(routes).toContain(route);
    }
  });

  test("the agent's check-in and me take its token; enrolment takes the code", () => {
    const endpoints = DeviceAgentApi.endpoints;

    expect(endpoints.enrol.middlewares.size).toBe(0);
    expect(endpoints.checkIn.middlewares.has(DeviceAgentAuthentication)).toBe(true);
    expect(endpoints.me.middlewares.has(DeviceAgentAuthentication)).toBe(true);
  });

  test("a check-in reports each check once, with a UUID run id", () => {
    const decode = Schema.decodeUnknownResult(DeviceCheckIn);

    const check = {
      kind: "disk_encryption",
      status: "pass",
      observed_at: "2026-12-03T10:00:00.000Z",
      evidence: {
        command: "fdesetup status",
        exit_code: 0,
        stdout: "FileVault is On.",
        duration_ms: 12,
      },
      reason: "enabled",
    };

    const body = {
      run_id: "1b4e28ba-2fa1-4d2b-883f-0016d3cca427",
      agent_version: "1.0.0",
      checks: [check],
    };

    expect(Result.isSuccess(decode(body))).toBe(true);
    expect(Result.isFailure(decode({ ...body, checks: [check, check] }))).toBe(true);
    expect(Result.isFailure(decode({ ...body, run_id: "run-1" }))).toBe(true);
    expect(
      Result.isFailure(decode({ ...body, checks: [{ ...check, kind: "os_up_to_date" }] })),
    ).toBe(true);
    expect(
      Result.isFailure(
        decode({
          ...body,
          checks: [{ ...check, evidence: { ...check.evidence, stdout: "a\u0000b" } }],
        }),
      ),
    ).toBe(true);
  });
});
