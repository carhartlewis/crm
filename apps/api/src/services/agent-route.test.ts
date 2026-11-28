import { describe, expect, test } from "bun:test";
import { agentRoute } from "./agent-route.ts";

describe("agentRoute", () => {
  test("an origin (eve dev) serves eve's routes at /eve/v1", () => {
    expect(agentRoute(new URL("http://localhost:2000"), "/eve/v1/session").href).toBe(
      "http://localhost:2000/eve/v1/session",
    );
  });

  test("a workspace member's mount serves them at /eve/<name>/v1", () => {
    const crm = new URL("https://agent.crm.test/eve/crm");

    expect(agentRoute(crm, "/eve/v1/session/ses_1/stream?startIndex=4").href).toBe(
      "https://agent.crm.test/eve/crm/v1/session/ses_1/stream?startIndex=4",
    );
    expect(
      agentRoute(new URL("https://agent.crm.test/eve/workflows/"), "/eve/v1/steps/run").href,
    ).toBe("https://agent.crm.test/eve/workflows/v1/steps/run");
  });

  test("the sign-in callback prefix follows the mount", () => {
    expect(
      agentRoute(
        new URL("https://agent.crm.test/eve/crm"),
        "/eve/v1/connections/connections/callback/",
      ).href,
    ).toBe("https://agent.crm.test/eve/crm/v1/connections/connections/callback/");
  });

  test("other paths join under the base unchanged", () => {
    expect(agentRoute(new URL("https://proxy.crm.test/agent"), "/eve/v1/session").href).toBe(
      "https://proxy.crm.test/agent/eve/v1/session",
    );
  });
});
