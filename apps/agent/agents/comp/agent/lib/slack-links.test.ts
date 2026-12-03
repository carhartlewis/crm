import { expect, test } from "bun:test";
import { slackRecordLinks } from "./slack-links.ts";

test("Slack gets an explicit clickable local record link, preserving existing links and punctuation", () => {
  const origin = "https://localhost:3000";
  const href = origin + "/companies?sheet=company:com_1H9CBsjw9bM0pvQckqRpGGt8";
  expect(slackRecordLinks("Brex — " + href + ".", origin)).toBe(
    "Brex — [Open company in Comp AI](" + href + ").",
  );
  const named = "[Brex](" + href + ")";
  expect(slackRecordLinks(named, origin)).toBe(named);
  expect(slackRecordLinks(href, "https://example.org")).toBe(href);
});
