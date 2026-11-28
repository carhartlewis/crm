import { describe, expect, it } from "bun:test";
import { keyedByText, keyedLines } from "./list-keys";

describe("keyedLines", () => {
  it("keys each line by its text", () => {
    expect(keyedLines(["Read the company", "Send email"]).map(({ key }) => key)).toEqual([
      "Read the company",
      "Send email",
    ]);
  });

  it("gives a repeated line its own key, so two blockers with one sentence never share a key", () => {
    const keys = keyedLines(["Send email", "Wait", "Send email", "Send email"]).map(
      ({ key }) => key,
    );

    expect(keys).toEqual(["Send email", "Wait", "Send email#2", "Send email#3"]);
  });
});

describe("keyedByText", () => {
  it("keeps each item beside its key, so two steps with one name never share a key", () => {
    const sent = { name: "Send email", state: "succeeded" };
    const failed = { name: "Send email", state: "failed" };

    expect(keyedByText([sent, failed], (step) => step.name)).toEqual([
      { key: "Send email", item: sent },
      { key: "Send email#2", item: failed },
    ]);
  });
});
