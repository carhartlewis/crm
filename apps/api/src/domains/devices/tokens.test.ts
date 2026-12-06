import { describe, expect, test } from "bun:test";
import { createMemoryKv } from "@comp/core/kv";
import { bearerToken, challengeOf, hashSecret, newDeviceToken, sameSecret } from "./tokens.ts";
import { enrolmentCodes } from "./enrolment-codes-adapter.ts";

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

const enrolment = {
  workspaceId: "ws_1",
  personId: "per_1",
  userId: "user_1",
  challenge: challengeOf(VERIFIER),
};

describe("device credentials", () => {
  test("the S256 challenge matches RFC 7636", () => {
    expect(challengeOf(VERIFIER)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  test("a token is da1_ and 43 base64url characters; only its hash is stored", () => {
    const token = newDeviceToken((bytes) => bytes.fill(7));

    expect(token).toMatch(/^da1_[A-Za-z0-9_-]{43}$/);
    expect(hashSecret(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret(token)).not.toContain(token);
  });

  test("the bearer header names a da1 token or nothing", () => {
    expect(bearerToken("Bearer da1_abc")).toBe("da1_abc");
    expect(bearerToken("bearer da1_abc ")).toBe("da1_abc");
    expect(bearerToken("Bearer de1_abc")).toBeNull();
    expect(bearerToken("Basic da1_abc")).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });

  test("secrets compare by value", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
  });
});

describe("enrolment codes", () => {
  test("a code works once, with the verifier of its challenge", async () => {
    const kv = createMemoryKv();
    const codes = enrolmentCodes(kv);
    const code = await codes.issue(enrolment);

    expect(code).toMatch(/^de1_/);
    expect(await codes.redeem(code, VERIFIER)).toEqual(enrolment);
    expect(await codes.redeem(code, VERIFIER)).toBeNull();
  });

  test("a wrong verifier spends the code", async () => {
    const codes = enrolmentCodes(createMemoryKv());
    const code = await codes.issue(enrolment);

    expect(await codes.redeem(code, `${VERIFIER.slice(0, -1)}A`)).toBeNull();
    expect(await codes.redeem(code, VERIFIER)).toBeNull();
  });

  test("a code is kept by its hash and lapses after 10 minutes", async () => {
    let clock = 0;
    const kv = createMemoryKv(() => clock);
    const codes = enrolmentCodes(kv);
    const code = await codes.issue(enrolment);

    expect(await kv.get(`device:enrolment:${code}`)).toBeNull();
    expect(await kv.get(`device:enrolment:${hashSecret(code)}`)).not.toBeNull();

    clock = 600_001;

    expect(await codes.redeem(code, VERIFIER)).toBeNull();
  });

  test("a token is never an enrolment code", async () => {
    const codes = enrolmentCodes(createMemoryKv());

    expect(await codes.redeem(newDeviceToken(), VERIFIER)).toBeNull();
  });
});
