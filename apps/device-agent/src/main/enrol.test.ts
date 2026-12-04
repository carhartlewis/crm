import { describe, expect, test } from "bun:test";
import { challengeOf } from "../pkce.ts";
import type { DeviceInfo } from "../shared/types.ts";
import { connectUrl, enrolDevice } from "./enrol.ts";

const deviceInfo: DeviceInfo = {
  name: "Work MacBook",
  hostname: "work-macbook",
  platform: "macos",
  osVersion: "26.1",
  hardwareModel: "Mac15,3",
  hardwareUuid: "8D3F0A6C-0000-4000-8000-000000000000",
};

const enrolled = {
  token: "da1_token",
  device_id: "dev_1",
  expected_checks: ["disk_encryption", "firewall", "os_up_to_date"],
  workspace: { name: "Acme" },
  person: { name: "Pat Person" },
};

/** The browser: reads the enrolment URL and calls the loopback callback with a code. */
function browser(change: (url: URL) => URL = (url) => url) {
  const opened: URL[] = [];

  return {
    opened,
    openExternal: async (raw: string) => {
      const url = new URL(raw);

      opened.push(url);

      const callback = new URL(`http://127.0.0.1:${url.searchParams.get("port")}/callback`);

      callback.searchParams.set("code", "de1_code");
      callback.searchParams.set("state", url.searchParams.get("state") ?? "");

      void fetch(change(callback));
    },
  };
}

interface SentBody {
  readonly code: string;
  readonly code_verifier: string;
  readonly device: Readonly<Record<string, string | null>>;
}

function api() {
  const bodies: SentBody[] = [];

  return {
    bodies,
    fetch: async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.example/api/device-agent/enrolments");
      bodies.push(JSON.parse(String(init.body)));

      return Response.json(enrolled);
    },
  };
}

describe("enrolment through the browser", () => {
  test("the page gets the challenge; the API gets the code and its verifier", async () => {
    const page = browser();
    const server = api();

    const outcome = await enrolDevice({
      webUrl: "https://app.example",
      apiUrl: "https://api.example",
      agentVersion: "0.1.0",
      deviceInfo,
      openExternal: page.openExternal,
      fetch: server.fetch,
    });

    expect(outcome).toEqual({
      status: "enrolled",
      token: "da1_token",
      enrolment: {
        deviceId: "dev_1",
        workspaceName: "Acme",
        personName: "Pat Person",
        expectedChecks: ["disk_encryption", "firewall", "os_up_to_date"],
      },
    });

    const opened = page.opened[0];

    expect(opened?.origin).toBe("https://app.example");
    expect(opened?.pathname).toBe("/device-connect");
    expect(opened?.searchParams.get("name")).toBe("Work MacBook");

    const [body] = server.bodies;

    if (!body) throw new Error("The API got no enrolment.");

    expect(body.code).toBe("de1_code");
    expect(await challengeOf(body.code_verifier)).toBe(opened?.searchParams.get("challenge") ?? "");
    expect(body.device).toEqual({
      device_key: deviceInfo.hardwareUuid,
      name: "Work MacBook",
      hostname: "work-macbook",
      platform: "macos",
      os_version: "26.1",
      agent_version: "0.1.0",
      hardware_model: "Mac15,3",
    });
  });

  test("a callback with another state is refused, and the flow times out", async () => {
    const page = browser((url) => {
      url.searchParams.set("state", "forged");

      return url;
    });

    const server = api();

    const outcome = await enrolDevice({
      webUrl: "https://app.example",
      apiUrl: "https://api.example",
      agentVersion: "0.1.0",
      deviceInfo,
      openExternal: page.openExternal,
      fetch: server.fetch,
      timeoutMs: 200,
    });

    expect(outcome).toEqual({ status: "failed", message: "The sign-in took too long. Try again." });
    expect(server.bodies).toEqual([]);
  });

  test("cancelling ends the flow", async () => {
    const cancel = new AbortController();

    const outcome = await enrolDevice({
      webUrl: "https://app.example",
      apiUrl: "https://api.example",
      agentVersion: "0.1.0",
      deviceInfo,
      openExternal: async () => cancel.abort(),
      fetch: api().fetch,
      signal: cancel.signal,
    });

    expect(outcome).toEqual({ status: "cancelled" });
  });

  test("a device without a hardware id cannot enrol", async () => {
    const outcome = await enrolDevice({
      webUrl: "https://app.example",
      apiUrl: "https://api.example",
      agentVersion: "0.1.0",
      deviceInfo: { ...deviceInfo, hardwareUuid: null },
      openExternal: async () => {},
      fetch: api().fetch,
    });

    expect(outcome.status).toBe("failed");
  });

  test("the enrolment URL names its parameters", () => {
    const url = new URL(
      connectUrl({
        webUrl: "https://app.example",
        challenge: "c",
        state: "s",
        port: 5555,
        name: "Mac",
      }),
    );

    expect(Object.fromEntries(url.searchParams)).toEqual({
      challenge: "c",
      state: "s",
      port: "5555",
      name: "Mac",
    });
  });
});
