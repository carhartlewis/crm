import { describe, expect, test } from "bun:test";
import { chatActivity, turnTools } from "./chat-kind.ts";

const done = (name: string) => ({ name, kind: "tool", outcome: "completed" });

describe("a turn's tools for the chat's kind", () => {
  test("names each completed tool call once", () => {
    expect(turnTools([done("web_search"), done("browser"), done("web_search")])).toEqual([
      "web_search",
      "browser",
    ]);
  });

  test("leaves out refused, unfinished and non-tool calls", () => {
    expect(
      turnTools([
        { name: "browser", kind: "tool", outcome: "rejected" },
        { name: "publish_artifact", kind: "tool" },
        { name: "research-company", kind: "skill", outcome: "completed" },
        { name: "agent", kind: "agent", outcome: "completed" },
      ]),
    ).toEqual([]);
  });

  test("reports a turn only when a tool raises the chat above a plain chat", () => {
    expect(chatActivity("ses_1", [done("bash"), done("connections__comp__list_controls")])).toBe(
      null,
    );
    expect(chatActivity("ses_1", [done("bash"), done("publish_artifact")])).toEqual({
      sessionId: "ses_1",
      tools: ["bash", "publish_artifact"],
    });
  });
});
