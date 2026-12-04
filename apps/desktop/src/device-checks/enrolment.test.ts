import { describe, expect, test } from "bun:test";
import type { DeviceEnrolled } from "@comp/core/api";
import { enrolBody, redeemEnrolment } from "./enrolment.ts";

const body = enrolBody({
  code: "de1_onetimecode1234567",
  verifier: "v".repeat(43),
  facts: {
    name: "Work MacBook",
    hostname: "work-macbook.local",
    platform: "macos",
    osVersion: "26.1",
    hardwareUuid: "6F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9",
  },
  appVersion: "0.4.0",
});

const answering = (status: number, text: string) => async () => new Response(text, { status });

describe("redeeming an enrolment code", () => {
  test("names the workspace the API enrolled the device in", async () => {
    const enrolled: typeof DeviceEnrolled.Type = {
      token: "da1_token",
      device_id: "dev_1",
      expected_checks: ["disk_encryption"],
      workspace: { id: "ws_acme", name: "Acme" },
      person: { name: "Pat Person" },
    };

    expect(
      await redeemEnrolment(
        { fetch: answering(200, JSON.stringify(enrolled)), apiUrl: "https://api.example" },
        body,
      ),
    ).toEqual({
      status: "enrolled",
      workspaceId: "ws_acme",
      device: { deviceId: "dev_1", token: "da1_token", expectedChecks: ["disk_encryption"] },
    });
  });

  test("an answer without its workspace is a failed enrolment", async () => {
    const outcome = await redeemEnrolment(
      {
        fetch: answering(
          200,
          JSON.stringify({
            token: "da1_token",
            device_id: "dev_1",
            expected_checks: [],
            workspace: { name: "Acme" },
            person: { name: "Pat Person" },
          }),
        ),
        apiUrl: "https://api.example",
      },
      body,
    );

    expect(outcome.status).toBe("failed");
  });
});
