import { expect, test } from "bun:test";
import { viewerCommand } from "./actions.ts";

test("cookie imports stay outside command arguments", () => {
  const command = viewerCommand({
    type: "cookies",
    cookies: [
      {
        name: "auth",
        value: "secret",
        domain: "example.com",
        path: "/",
        secure: true,
        httpOnly: true,
      },
    ],
  });

  expect(command.args).toEqual([]);
  expect(command.cookies).toHaveLength(1);
  expect(command.source).toBe("user");
});

test("navigation text cannot become shell code", () => {
  expect(
    viewerCommand({ type: "navigate", url: "https://example.com/$(touch%20bad)" }).args,
  ).toEqual(["open", "https://example.com/$(touch%20bad)"]);
});
