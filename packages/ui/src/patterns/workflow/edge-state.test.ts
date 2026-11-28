import { describe, expect, it } from "bun:test";
import { edgeState } from "./edge-state";

describe("edgeState", () => {
  it("moves the edge into a step that the agent writes, before any run state", () => {
    expect(edgeState({ source: "not_run", target: "canceled", targetWriting: "adding" })).toBe(
      "active",
    );
    expect(edgeState({ source: "not_run", target: "not_run", targetWriting: "editing" })).toBe(
      "active",
    );
  });

  it("stops moving once the call lands", () => {
    expect(edgeState({ source: "not_run", target: "not_run", targetWriting: "settling" })).toBe(
      "idle",
    );
  });

  it("dots the edge into a canceled step", () => {
    expect(edgeState({ source: "succeeded", target: "canceled" })).toBe("canceled");
  });

  it("moves the edge into a live step after a step that succeeded", () => {
    expect(edgeState({ source: "succeeded", target: "running" })).toBe("active");
    expect(edgeState({ source: "succeeded", target: "agent_working" })).toBe("active");
    expect(edgeState({ source: "succeeded", target: "each_running" })).toBe("active");
    expect(edgeState({ source: "queued", target: "running" })).toBe("idle");
  });

  it("darkens the edge between two steps that succeeded", () => {
    expect(edgeState({ source: "succeeded", target: "succeeded" })).toBe("done");
  });

  it("keeps every other edge idle", () => {
    expect(edgeState({ source: "succeeded", target: "failed" })).toBe("idle");
    expect(edgeState({ source: "skipped", target: "not_run" })).toBe("idle");
    expect(edgeState({ source: "not_run", target: "not_run" })).toBe("idle");
  });
});
