import { describe, expect, test } from "bun:test";
import { conversationOf, type SessionStreamEvent } from "eve/client";
import { readerEvents } from "./reader-events.ts";
import {
  ARTIFACT,
  ARTIFACT_CALL,
  ASKED,
  BROWSER_CALL,
  REPLY,
  SESSION_EVENTS,
} from "./reader-events.fixture.ts";

const owner = { runId: "run_1" };

/** Where a reader read an event, as `SessionEventMeta`. */
interface LineEnd {
  readonly endOfLine?: boolean;
  readonly next?: number;
}

const at = (line: number, index: number, end: LineEnd = {}) => ({
  position: { line, index },
  at: "2026-12-07T09:00:00.000Z",
  ...end,
});

/** A tool's input: what the model wrote, or nothing when it didn't validate. */
type Input = Readonly<Record<string, string>> | null;

const tool = (callId: string, name: string, input: Input) => ({
  type: "call.requested",
  scope: { turnId: "t1", runId: "run_1" },
  data: { callId, owner, capability: { kind: "tool", name }, input },
  meta: at(2, 0),
});

/** What a `call.settled` fact carries besides its call. */
interface Settled {
  readonly outcome?: string;
  readonly output?: object;
  readonly outputRef?: { readonly ref: string };
  readonly label?: string;
  readonly error?: { readonly code: string; readonly message: string; readonly hint?: string };
}

const settled = (callId: string, data: Settled = {}) => ({
  type: "call.settled",
  scope: { turnId: "t1" },
  data: { callId, outcome: "completed", ...data },
  meta: at(3, 0),
});

/** The filtered events, compared as plain JSON values like the history response's. */
const read = (events: readonly unknown[]): readonly unknown[] => readerEvents(events);

describe("a shared chat's events, as a reader gets them (ADR 0066)", () => {
  test("keeps what the starter sent and the agent's text and reasoning as they are", () => {
    const events = [
      { type: "session.started", data: {}, meta: at(0, 0) },
      {
        type: "delivery.consumed",
        data: {
          deliveryId: "d1",
          turnId: "t1",
          parts: [{ kind: "text", text: "Who are our biggest customers?" }],
        },
        meta: at(1, 0),
      },
      {
        type: "turn.started",
        data: { turnId: "t1", cause: { deliveryId: "d1" }, follows: null },
        meta: at(1, 1),
      },
      {
        type: "content.delta",
        data: { partId: "p1", kind: "reasoning", delta: "Thinking" },
        meta: at(1, 2),
      },
      {
        type: "content.completed",
        data: { partId: "p2", kind: "text", value: "Acme and Globex.", phase: "reply" },
        meta: at(1, 3),
      },
      {
        type: "turn.settled",
        data: { turnId: "t1", outcome: "completed", reply: ["p2"] },
        meta: at(1, 4),
      },
    ];

    expect(read(events)).toEqual(events);
  });

  test("other tools keep their name and state, without their input, output or label", () => {
    const events = [
      {
        type: "call.input",
        data: { callId: "c1", name: "read_inbox", kind: "tool", delta: '{"query":' },
        meta: at(2, 0),
      },
      { type: "call.input", data: { callId: "c1", delta: '"salary"}' }, meta: at(2, 1) },
      tool("c1", "read_inbox", { query: "salary" }),
      {
        type: "call.started",
        data: { callId: "c1", clearedBy: { policy: "auto" } },
        meta: at(2, 2),
      },
      {
        type: "call.progress",
        data: { callId: "c1", output: { read: 3 }, label: "Reading Re: salary" },
        meta: at(2, 3),
      },
      settled("c1", {
        output: { mail: "private" },
        outputRef: { ref: "/x" },
        label: "Read Re: salary",
      }),
    ];

    expect(read(events)).toEqual([
      { ...events[0], data: { callId: "c1", name: "read_inbox", kind: "tool", delta: "" } },
      { ...events[1], data: { callId: "c1", delta: "" } },
      {
        ...events[2],
        data: {
          callId: "c1",
          owner,
          capability: { kind: "tool", name: "read_inbox" },
          input: null,
        },
      },
      events[3],
      { ...events[4], data: { callId: "c1", output: null } },
      { ...events[5], data: { callId: "c1", outcome: "completed", output: null } },
    ]);
  });

  test("a failed call keeps its code but not its message", () => {
    const events = [
      settled("c1", {
        outcome: "failed",
        error: { code: "TOOL_FAILED", message: "No access to jane@example.com", hint: "Sign in" },
      }),
      {
        ...tool("c2", "browser", null),
        data: {
          ...tool("c2", "browser", null).data,
          inputError: { code: "INVALID_INPUT", message: "url: https://intranet/secret" },
        },
      },
      {
        type: "task.ended",
        data: { taskId: "k1", outcome: "failed", error: { code: "E", message: "the page text" } },
        meta: at(4, 0),
      },
    ];

    expect(read(events)).toEqual([
      {
        ...events[0],
        data: {
          callId: "c1",
          outcome: "failed",
          output: null,
          error: { code: "TOOL_FAILED", message: "The tool call failed." },
        },
      },
      {
        ...events[1],
        data: {
          callId: "c2",
          owner,
          capability: { kind: "tool", name: "browser" },
          input: null,
          inputError: { code: "INVALID_INPUT", message: "The tool call failed." },
        },
      },
      {
        ...events[2],
        data: {
          taskId: "k1",
          outcome: "failed",
          error: { code: "E", message: "The tool call failed." },
        },
      },
    ]);
  });

  test("publish_artifact calls stay whole, so the reader opens the artifacts", () => {
    const output = { path: "deck.pptx", title: "Deck", data: "UEsDBA==", preview: "JVBERi0=" };

    const events = [
      {
        type: "call.input",
        data: { callId: "a1", name: "publish_artifact", kind: "tool", delta: "{" },
        meta: at(2, 0),
      },
      { type: "call.input", data: { callId: "a1", delta: '"path":"deck.pptx"}' }, meta: at(2, 1) },
      tool("a1", "publish_artifact", { path: "deck.pptx", title: "Deck" }),
      { type: "call.progress", data: { callId: "a1", output: { step: 1 } }, meta: at(2, 2) },
      settled("a1", { output }),
    ];

    expect(read(events)).toEqual(events);
  });

  test("leaves out prompts, answers and events it doesn't know; a paused turn stays, without its prompts", () => {
    const events = [
      tool("c1", "send_email", { to: "a@b.c" }),
      {
        type: "interaction.opened",
        data: {
          interactionId: "i1",
          subject: { callId: "c1" },
          request: { kind: "approval", prompt: "Send the email to a@b.c?" },
        },
        meta: at(2, 1, { endOfLine: false }),
      },
      {
        type: "turn.paused",
        data: { turnId: "t1", awaiting: [{ interactionId: "i1" }] },
        meta: at(2, 2, { next: 4 }),
      },
      {
        type: "response.submitted",
        data: {
          responseId: "r1",
          interactionId: "i1",
          deliveryId: "d2",
          value: { optionId: "approve" },
        },
        meta: at(4, 0),
      },
      {
        type: "interaction.settled",
        data: { interactionId: "i1", outcome: "accepted" },
        meta: at(4, 1),
      },
      { type: "future.thing", data: { secret: 1 }, meta: at(5, 0) },
      { type: "heartbeat" },
      null,
    ];

    expect(read(events)).toEqual([
      {
        ...events[0],
        data: {
          callId: "c1",
          owner,
          capability: { kind: "tool", name: "send_email" },
          input: null,
        },
      },
      // The reader's page shows the turn waiting on the starter, not working.
      { ...events[2], data: { turnId: "t1", awaiting: [] } },
    ]);
  });

  test("when the line's last event is left out, the last kept one ends it", () => {
    const events = [
      tool("c1", "send_email", { to: "a@b.c" }),
      {
        type: "interaction.opened",
        data: {
          interactionId: "i1",
          subject: { callId: "c1" },
          request: { kind: "approval", prompt: "Send the email to a@b.c?" },
        },
        meta: at(2, 1, { next: 4 }),
      },
    ];

    expect(read(events)).toEqual([
      {
        ...events[0],
        data: {
          callId: "c1",
          owner,
          capability: { kind: "tool", name: "send_email" },
          input: null,
        },
        meta: at(2, 0, { next: 4 }),
      },
    ]);
  });

  test("a dropped event mid-line leaves the line open", () => {
    const events = [
      {
        type: "turn.started",
        data: { turnId: "t1", cause: {}, follows: null },
        meta: at(1, 0, { endOfLine: false }),
      },
      {
        type: "interaction.opened",
        data: {
          interactionId: "i1",
          subject: { turnId: "t1" },
          request: { kind: "question", prompt: "?" },
        },
        meta: at(1, 1, { endOfLine: false }),
      },
      { type: "turn.settled", data: { turnId: "t1", outcome: "completed" }, meta: at(1, 2) },
    ];

    expect(read(events)).toEqual([events[0], events[2]]);
  });
});

/** The messages eve's client projects from a stream read, as the chat page renders them. */
const messagesOf = (events: readonly unknown[]) =>
  // SAFETY: the fixture is a recorded eve 1.5 stream; the reader's events are a filtered copy.
  conversationOf(events as readonly SessionStreamEvent[]).messages;

describe("a recorded eve session, as a reader's page projects it (ADR 0066)", () => {
  test("the reader gets the conversation and the artifact, and the other tool without its data", () => {
    const reader = messagesOf(readerEvents(SESSION_EVENTS));

    // The starter's own projection, for comparison: the same messages and parts.
    expect(reader.map((message) => message.id)).toEqual(
      messagesOf(SESSION_EVENTS).map((message) => message.id),
    );

    const [asked, reply] = reader;

    expect(asked).toMatchObject({ role: "user", parts: [{ type: "text", text: ASKED }] });
    expect(reply?.role).toBe("assistant");
    expect(reply?.parts).toEqual([
      expect.objectContaining({
        type: "tool",
        callId: BROWSER_CALL,
        name: "browser",
        state: "completed",
        input: null,
        output: null,
      }),
      expect.objectContaining({
        type: "tool",
        callId: ARTIFACT_CALL,
        name: "publish_artifact",
        state: "completed",
        input: { path: ARTIFACT.path, title: ARTIFACT.title },
        output: ARTIFACT,
      }),
      expect.objectContaining({ type: "text", text: REPLY, state: "done" }),
    ]);
    expect(JSON.stringify(reader)).not.toContain("Welcome aboard");
    expect(JSON.stringify(reader)).not.toContain('signup.example.com/"]');
  });

  test("a turn waiting on the starter's approval still projects what came before it", () => {
    const upToTheCall = SESSION_EVENTS.slice(0, 11);

    const waiting = [
      ...upToTheCall,
      {
        type: "interaction.opened",
        data: {
          interactionId: "int_0",
          subject: { callId: BROWSER_CALL },
          request: { kind: "approval", prompt: "Open https://signup.example.com/?" },
        },
        scope: { turnId: "turn_0" },
        meta: { at: "2026-12-02T19:23:29.680Z", endOfLine: false, position: { index: 1, line: 8 } },
      },
      {
        type: "turn.paused",
        data: { turnId: "turn_0", awaiting: [{ interactionId: "int_0" }] },
        scope: { turnId: "turn_0" },
        meta: { at: "2026-12-02T19:23:29.680Z", endOfLine: true, position: { index: 2, line: 8 } },
      },
    ];

    const reader = messagesOf(readerEvents(waiting));

    expect(reader.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(reader[1]?.parts).toContainEqual(
      expect.objectContaining({ type: "tool", name: "browser", state: "requested", input: null }),
    );
    expect(JSON.stringify(reader)).not.toContain("Open https://");
  });
});
