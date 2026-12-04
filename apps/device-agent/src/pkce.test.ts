import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { EnrolDevice, StartDeviceEnrolment } from "@comp/core/api";
import { challengeOf, createVerifier } from "./pkce.ts";

describe("PKCE", () => {
  test("matches the S256 example of RFC 7636", async () => {
    expect(await challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("a verifier and its challenge pass the API's enrolment schemas", async () => {
    const verifier = createVerifier((bytes) => bytes.fill(255));

    expect(verifier).toHaveLength(43);

    const challenge = await challengeOf(verifier);

    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(StartDeviceEnrolment)({ code_challenge: challenge }),
      ),
    ).toBe(true);

    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(EnrolDevice)({
          code: "de1_code",
          code_verifier: verifier,
          device: {
            device_key: "8D3F0A6C-0000-4000-8000-000000000000",
            name: "Work MacBook",
            hostname: "work-macbook",
            platform: "macos",
            os_version: "26.1",
            agent_version: "0.1.0",
          },
        }),
      ),
    ).toBe(true);
  });
});
