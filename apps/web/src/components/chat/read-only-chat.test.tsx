import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EveMessage } from "eve/client";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { type ReactNode, use } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArtifactContext } from "./artifact-context.ts";
import { ArtifactPane } from "./artifact-pane.tsx";
import { ReadOnlyTranscript } from "./chat-view.tsx";
import { ReadOnlyLabel, SharedBadge, ShareChip } from "./share-menu.tsx";
import type { Chat } from "../../lib/chats.ts";

const withUrl = (node: ReactNode, search = "") =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <NuqsTestingAdapter searchParams={search}>{node}</NuqsTestingAdapter>
    </QueryClientProvider>,
  );

// Text renders through the workspace's synced records, so these messages hold a file the
// starter sent and the artifact the agent published.
const question: EveMessage = {
  id: "ask",
  role: "user",
  parts: [
    {
      type: "file",
      url: "https://files.example.com/contracts.pdf",
      mediaType: "application/pdf",
      filename: "contracts.pdf",
    },
  ],
};

const reply: EveMessage = {
  id: "reply",
  role: "assistant",
  parts: [
    {
      type: "tool",
      callId: "a1",
      kind: "tool",
      stepIndex: 0,
      name: "publish_artifact",
      label: "Publish artifact",
      state: "completed",
      input: { path: "renewals.csv", title: "Renewals" },
      output: { path: "renewals.csv", title: "Renewals", data: "YSxi" },
    },
    // Another tool, as a reader gets it: no input or output.
    {
      type: "tool",
      callId: "c1",
      kind: "tool",
      stepIndex: 1,
      name: "read_inbox",
      label: "Read inbox",
      state: "completed",
      input: null,
      output: null,
    },
  ],
};

/** A chat row's visibility chip, as its starter sees it on Overview. */
const shown = (row: Chat) => withUrl(<ShareChip chat={row} workspaceId="ws_acme" />);

/** Says whether the pane hands its open artifact to a composer. */
function Probe() {
  return <span>{use(ArtifactContext) === null ? "no context" : "context"}</span>;
}

describe("a chat shared by link, as a reader reads it (ADR 0066)", () => {
  test("shows the conversation and its artifacts, with no composer", () => {
    const html = withUrl(<ReadOnlyTranscript messages={[question, reply]} />);

    expect(html).toContain("contracts.pdf");
    // The artifact opens in the pane: its button is there.
    expect(html).toContain("Renewals");
    expect(html).not.toContain("data-chat-editor");
    expect(html).not.toContain("contenteditable");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Retry");
    expect(html).not.toContain("Edit and resend");
    expect(html).not.toContain("New chat from here");
  });

  test("shows that the agent is working while the starter's turn runs, and not after", () => {
    expect(withUrl(<ReadOnlyTranscript messages={[question]} turnId="t1" />)).toContain("Working");
    expect(withUrl(<ReadOnlyTranscript messages={[question, reply]} />)).not.toContain("Working");
  });

  test("a turn waiting on the starter's approval says so instead of working", () => {
    const html = withUrl(
      <ReadOnlyTranscript messages={[question]} turnId="t1" waitingFor="Alice Adams" />,
    );

    expect(html).toContain("Waiting for Alice Adams");
    expect(html).not.toContain("Working");
  });

  test("an artifact pane hands no artifact to a composer for a reader", () => {
    const open = "?artifact=renewals.csv";

    expect(
      withUrl(
        <ArtifactPane readOnly messages={[reply]}>
          <Probe />
        </ArtifactPane>,
        open,
      ),
    ).toContain("no context");

    expect(
      withUrl(
        <ArtifactPane messages={[reply]}>
          <Probe />
        </ArtifactPane>,
        open,
      ),
    ).toContain(">context<");
  });

  test("the header says whose chat it is and that it is read only", () => {
    expect(renderToStaticMarkup(<ReadOnlyLabel starterName="Pat Lee" />)).toContain(
      "Shared by Pat Lee · Read only",
    );
    expect(renderToStaticMarkup(<ReadOnlyLabel starterName={null} />)).toContain(
      "Shared · Read only",
    );
  });
});

describe("the starter's share controls", () => {
  const chat: Chat = {
    id: "cht_renewals",
    workspace_id: "ws_acme",
    created_by_id: "usr_pat",
    title: "Vendor renewals",
    created_at: "2026-12-07T09:00:00.000Z",
    updated_at: "2026-12-07T09:00:00.000Z",
    last_message_at: "2026-12-07T09:30:00.000Z",
    permission_mode: "manual",
  };

  test("the chip says whether the chat is private or shared", () => {
    expect(shown(chat)).toContain("Private");
    expect(shown({ ...chat, shared_at: null })).toContain("Private");
    expect(shown({ ...chat, shared_at: "2026-12-07T10:00:00.000Z" })).toContain("Shared");
    expect(shown({ ...chat, shared_at: "2026-12-07T10:00:00.000Z" })).not.toContain("Private");
  });

  test("the chat page marks a shared chat", () => {
    expect(renderToStaticMarkup(<SharedBadge />)).toContain("Shared");
  });
});
