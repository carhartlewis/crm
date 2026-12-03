import { describe, expect, test } from "bun:test";
import { HttpApi } from "effect/http-api";
import { COMPLIANCE_GROUPS } from "./index.ts";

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
