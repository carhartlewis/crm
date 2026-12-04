import { expect, test } from "bun:test";
import { builderConfig, RELEASE_TAG } from "../electron-builder.config.ts";

test("the update feed is the one device-agent release, never the repository's latest", () => {
  const config = builderConfig({
    assets: "assets",
    output: "release",
    electronVersion: "45.5.0",
    signed: false,
  });

  expect(RELEASE_TAG).toBe("device-agent");
  expect(config.publish).toEqual({
    provider: "generic",
    url: "https://github.com/carhartlewis/crm/releases/download/device-agent",
  });
});
