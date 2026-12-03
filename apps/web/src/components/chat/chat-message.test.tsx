import { withArtifact, displayMessage } from "./artifact-context.ts";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMessage } from "./chat-view.tsx";
import type { ToolPart } from "./tool-steps.ts";

test("company lookup activity stays out of the transcript across call states", () => {
  for (const state of ["running", "completed", "failed"] as const) {
    const part: ToolPart = {
      type: "tool",
      callId: "lookup",
      kind: "tool",
      stepIndex: 0,
      name: "connections__comp__lookup_company",
      label: "Lookup company",
      state,
      input: { name: "Mercury" },
      error: state === "failed" ? { code: "timeout", message: "Request timed out" } : undefined,
    };

    const html = renderToStaticMarkup(
      <ChatMessage
        message={{ id: "reply", role: "assistant", parts: [part] }}
        actions={{ copy: undefined, retry: undefined, edit: undefined, branch: undefined }}
        onAnswer={() => {}}
        onAsk={() => {}}
      />,
    );

    expect(html).toBe("");
  }
});

test("artifact edit context stays in the agent message and out of the member's text", () => {
  const words = "I prefer shorter paragraphs";

  const text = withArtifact(words, {
    title: "Pitch",
    path: "/workspace/pitch.html",
    revision: "chatcmpl-tool-123",
    page: 2,
    quote: 'A "quote"\nacross lines',
  });

  expect(text).toContain("/workspace/pitch.html");
  expect(
    displayMessage({
      id: "member",
      role: "user",
      parts: [{ type: "text", text, state: "done" }],
    }).parts[0],
  ).toMatchObject({ text: words });
});
