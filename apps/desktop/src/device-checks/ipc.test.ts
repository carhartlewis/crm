import { describe, expect, test } from "bun:test";
import {
  decodeAccount,
  decodeChallenge,
  decodeCode,
  DEVICE_CHECKS_OFF,
  deviceChecksEnabled,
} from "./ipc.ts";

describe("what the window may send about device checks", () => {
  test("an account is two ids or null, and nothing else comes along", () => {
    expect(decodeAccount(null)).toBeNull();
    expect(
      decodeAccount({ userId: "usr_1", workspaceId: "ws_1", verifier: "not for main" }),
    ).toEqual({ userId: "usr_1", workspaceId: "ws_1" });

    for (const bad of [{ userId: "usr_1" }, { userId: "../x", workspaceId: "ws_1" }, "usr_1", 1]) {
      expect(() => decodeAccount(bad)).toThrow();
    }
  });

  test("a challenge is S256 and a code is an enrolment code", () => {
    expect(decodeChallenge("a".repeat(43))).toBe("a".repeat(43));
    expect(() => decodeChallenge("short")).toThrow();
    expect(decodeCode("de1_abcdefghijklmnopqrst")).toBe("de1_abcdefghijklmnopqrst");
    expect(() => decodeCode("da1_abcdefghijklmnopqrst")).toThrow();
  });

  test("checks run in every packaged build, and in dev unless COMP_DEVICE_CHECKS=0", () => {
    expect(deviceChecksEnabled({ packaged: true, flag: undefined })).toBe(true);
    expect(deviceChecksEnabled({ packaged: true, flag: "0" })).toBe(true);
    expect(deviceChecksEnabled({ packaged: false, flag: undefined })).toBe(true);
    expect(deviceChecksEnabled({ packaged: false, flag: "1" })).toBe(true);
    expect(deviceChecksEnabled({ packaged: false, flag: "0" })).toBe(false);
  });

  test("a build without checks reports them off, with the reason", () => {
    expect(DEVICE_CHECKS_OFF).toMatchObject({ status: "off", account: null, checkedInAt: null });
    expect(DEVICE_CHECKS_OFF.message).toContain("COMP_DEVICE_CHECKS=0");
  });
});
