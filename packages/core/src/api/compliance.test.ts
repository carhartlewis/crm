import { describe, expect, test } from "bun:test";
import { HttpApi } from "effect/http-api";
import { COMPLIANCE_GROUPS, PHASE_2_GROUPS } from "./index.ts";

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

describe("phase 2 API groups", () => {
  test("join the compliance groups with no clashing endpoint", () => {
    const api = HttpApi.make("phase2")
      .add(...COMPLIANCE_GROUPS)
      .add(...PHASE_2_GROUPS)
      .prefix("/api");

    const routes: string[] = [];

    for (const group of Object.values(api.groups)) {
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
    ]) {
      expect(routes).toContain(route);
    }
  });
});
