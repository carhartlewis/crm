import { describe, expect, test } from "bun:test";
import { HttpApi } from "effect/http-api";
import { CompApi, COMPLIANCE_GROUPS, PHASE_3_GROUPS } from "./index.ts";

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

describe("phase 3 API groups", () => {
  test("join CompApi with no clashing endpoint", () => {
    const phase3 = HttpApi.make("phase3")
      .add(...PHASE_3_GROUPS)
      .prefix("/api");

    const routes: string[] = [];

    for (const group of [...Object.values(CompApi.groups), ...Object.values(phase3.groups)]) {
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
