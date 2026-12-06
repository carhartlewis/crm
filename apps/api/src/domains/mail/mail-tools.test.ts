import { expect, test } from "bun:test";
import { GmailError } from "@comp/mail/gmail";
import { Effect } from "effect";
import { Pool } from "pg";
import { mailTools } from "./mail-tools.ts";

const caller = { userId: "user_1", workspaceId: "ws_1" };

// Never connects: the sync tool does not query.
const db = new Pool();

test("a Gmail refusal during sync is a tool error with Gmail's reason", async () => {
  const tools = mailTools(db, caller, undefined, undefined, {
    sync: () =>
      Effect.fail(
        new GmailError({ reason: "forbidden", status: 403, message: "Gmail API is disabled." }),
      ),
  });

  const sync = tools.find((item) => item.tool.name === "comp__sync_google_mail");

  expect(sync && (await Effect.runPromise(sync.call({})))).toEqual({
    isError: true,
    content: [{ type: "text", text: "Google Mail: Gmail API is disabled." }],
  });
});
