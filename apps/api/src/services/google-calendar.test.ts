import { expect, test } from "bun:test";
import { calendarFailure } from "./google-calendar.ts";

test.each([
  [
    { details: [{ reason: "SERVICE_DISABLED" }], errors: [{ reason: "forbidden" }] },
    "project administrator",
  ],
  [{ errors: [{ reason: "accessNotConfigured" }] }, "project administrator"],
  [{ details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] }, "Update Google permissions"],
  [{ errors: [{ reason: "userRateLimitExceeded" }] }, "rate limit"],
  [{ errors: [{ reason: "forbidden" }] }, "HTTP 403"],
] as const)("identifies the action for Calendar error %j", async (error, expected) => {
  expect(await calendarFailure(Response.json({ error }, { status: 403 }))).toContain(expected);
});
