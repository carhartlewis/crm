import { describe, expect, test } from "bun:test";
import {
  cleanDeviceName,
  connectCallbackUrl,
  connectSearch,
  parseConnectParams,
} from "./device-connect.ts";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("the device agent's browser handoff", () => {
  test("reads the agent's link and refuses a bad one before it reaches the API", () => {
    const search = connectSearch({
      challenge: CHALLENGE,
      state: "state-123456",
      port: 49_152,
      name: "Ada's MacBook Pro",
    });

    expect(search).toEqual({
      challenge: CHALLENGE,
      state: "state-123456",
      port: "49152",
      name: "Ada's MacBook Pro",
    });
    expect(parseConnectParams(search)).toEqual({
      ok: true,
      params: {
        challenge: CHALLENGE,
        state: "state-123456",
        port: 49_152,
        name: "Ada's MacBook Pro",
      },
    });
    expect(parseConnectParams({ ...search, name: undefined })).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(parseConnectParams({ ...search, port: "80" })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(parseConnectParams({ ...search, port: "70000" }).ok).toBe(false);
    expect(parseConnectParams({ ...search, port: "4915a" }).ok).toBe(false);
    expect(parseConnectParams({ ...search, challenge: "short" }).ok).toBe(false);
    expect(parseConnectParams({ ...search, state: "a&b=c" }).ok).toBe(false);
  });

  test("a device name from a link shows only visible characters, capped", () => {
    expect(cleanDeviceName("Ada\u202E's Mac\u200B\n")).toBe("Ada's Mac");
    expect(cleanDeviceName("x".repeat(100))).toHaveLength(64);
  });

  test("the code goes only to this computer's agent", () => {
    const url = new URL(
      connectCallbackUrl({ port: 49_152, code: "de1_abc+/=", state: "state-123456" }),
    );

    expect(url.origin).toBe("http://127.0.0.1:49152");
    expect(url.pathname).toBe("/callback");
    expect(url.searchParams.get("code")).toBe("de1_abc+/=");
    expect(url.searchParams.get("state")).toBe("state-123456");
  });
});
