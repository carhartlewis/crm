import { describe, expect, test } from "bun:test";
import type { JevClient } from "@comp/memory/jev";
import type { AuthFn } from "eve/channels/auth";
import { handleJudgePage } from "./page-judge-route.ts";

const api: AuthFn<Request> = async () => ({
  authenticator: "comp-proxy",
  principalType: "service",
  principalId: "comp-api",
  attributes: {},
});

const member: AuthFn<Request> = async () => ({
  authenticator: "comp-proxy",
  principalType: "user",
  principalId: "usr_1",
  attributes: {},
});

const nobody: AuthFn<Request> = async () => null;

const ready: JevClient = {
  decide: async () => ({
    model: "typesafe-ai/jev",
    answers: { page: { type: "choice", choice: "target", probability: 0.9 } },
  }),
};

const body = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  sites: ["google.com"],
  account: null,
  purpose: null,
  expect_text: null,
  reading: { text: "Users", labels: "" },
};

/** A request to the route with this JSON text as its body. */
const post = (json: string) =>
  new Request("http://agent/eve/v1/captures/judge", { method: "POST", body: json });

describe("handleJudgePage", () => {
  test("answers the API with a verdict", async () => {
    const response = await handleJudgePage(post(JSON.stringify(body)), { auth: api, jev: ready });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "ready", model: "typesafe-ai/jev" });
  });

  test("refuses a caller without the proxy secret, and a member", async () => {
    expect(
      (await handleJudgePage(post(JSON.stringify(body)), { auth: nobody, jev: ready })).status,
    ).toBe(401);
    expect(
      (await handleJudgePage(post(JSON.stringify(body)), { auth: member, jev: ready })).status,
    ).toBe(403);
  });

  test("refuses a body that is not a page to judge", async () => {
    const response = await handleJudgePage(post(JSON.stringify({ url: 1 })), {
      auth: api,
      jev: ready,
    });

    expect(response.status).toBe(400);
  });

  test("says to try again later when Jev is missing or does not answer", async () => {
    const down: JevClient = {
      decide: async () => {
        throw new Error("gateway down");
      },
    };

    expect(
      (await handleJudgePage(post(JSON.stringify(body)), { auth: api, jev: null })).status,
    ).toBe(503);
    expect(
      (await handleJudgePage(post(JSON.stringify(body)), { auth: api, jev: down })).status,
    ).toBe(503);
  });
});
