import { describe, expect, it } from "bun:test";
import { chipWidth, visibleChipCount } from "./grant-overflow";

describe("visibleChipCount", () => {
  it("shows every chip that fits, with no +N chip", () => {
    expect(visibleChipCount([50, 50, 50], 158, 4)).toBe(3);
    expect(visibleChipCount([], 100)).toBe(0);
  });

  it("keeps room for the +N chip when chips overflow", () => {
    // +2 is chipWidth("+2") = 25px, plus the gap.
    expect(chipWidth("+2")).toBe(25);
    expect(visibleChipCount([60, 60, 60, 60], 160, 4)).toBe(2);
  });

  it("shows only the +N chip when even the first chip does not fit beside it", () => {
    expect(visibleChipCount([300, 20], 200, 4)).toBe(0);
  });

  it("estimates a chip's width from its text and logo", () => {
    expect(chipWidth("get_contact")).toBe(Math.ceil(11 * 6.4) + 12);
    expect(chipWidth("Slack", true)).toBe(Math.ceil(5 * 6.4) + 12 + 20);
  });
});
