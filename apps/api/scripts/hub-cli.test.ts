import { describe, expect, test } from "bun:test";
import { parseHubArgs } from "./hub-cli.ts";

describe("hub CLI arguments (spec 8.7, 8.8)", () => {
  test("reads a listener, a workspace and a date", () => {
    expect(
      parseHubArgs(["--listener", "tasks", "--workspace", "ws_1", "--since", "2026-12-01"], true),
    ).toEqual({
      ok: true,
      options: { listener: "tasks", workspaceId: "ws_1", since: new Date("2026-12-01") },
    });
    expect(parseHubArgs(["--listener", "control-state"], false)).toEqual({
      ok: true,
      options: { listener: "control-state", workspaceId: null, since: null },
    });
  });

  test("refuses a missing or malformed listener, a bad date and unknown flags", () => {
    expect(parseHubArgs([], true).ok).toBe(false);
    expect(parseHubArgs(["--listener", "Tasks"], true).ok).toBe(false);
    expect(parseHubArgs(["--listener", "tasks", "--since", "soon"], true).ok).toBe(false);
    expect(parseHubArgs(["--listener", "tasks", "--since", "2026-12-01"], false).ok).toBe(false);
  });
});
