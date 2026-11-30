import { expect, test } from "bun:test";
import { browserReadsOnly } from "./permissions.ts";

test("research can navigate while side-effecting browser actions require the chat's approval policy", () => {
  expect(browserReadsOnly("open")).toBe(true);
  expect(browserReadsOnly("snapshot")).toBe(true);

  for (const action of ["click", "fill", "press", "eval", "upload", "dialog", "unknown"]) {
    expect(browserReadsOnly(action)).toBe(false);
  }
});
