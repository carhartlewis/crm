import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { GmailError } from "./gmail.ts";
import { buildMimeSync, headerValue, type OutgoingMail, parseGmailMessage } from "./mime.ts";
import { createMemoryGmail } from "./testing.ts";

const START = Date.UTC(2026, 10, 28, 9, 0, 0);

function setup(options: { replaceMessageId?: boolean } = {}) {
  let now = START;

  const gmail = createMemoryGmail({
    address: "Ada@Example.com",
    displayName: "Ada",
    now: () => now,
    ...options,
  });

  return {
    gmail,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const outgoing: OutgoingMail = {
  from: { name: "Ada", email: "ada@example.com" },
  to: [{ email: "bob@example.org" }],
  subject: "Proposal",
  text: "Here it is",
  messageId: "<out_1@mail.comp.test>",
};

const run = Effect.runPromise;

describe("createMemoryGmail", () => {
  test("send stores a SENT message, logs history and keeps the client Message-ID", async () => {
    const { gmail } = setup();
    const before = gmail.historyId();

    const sent = await run(gmail.send({ raw: buildMimeSync(outgoing) }));

    expect(sent.labelIds).toEqual(["SENT"]);
    expect(sent.threadId).toBe(sent.id);

    const message = parseGmailMessage(await run(gmail.getMessage(sent.id, { format: "full" })));

    expect(message.messageId).toBe("<out_1@mail.comp.test>");
    expect(message.text).toBe("Here it is");
    expect(message.internalDate).toBe(START);

    const history = await run(gmail.listHistory({ startHistoryId: before }));

    expect(history.history?.[0]?.messagesAdded?.[0]?.message).toEqual({
      id: sent.id,
      threadId: sent.threadId,
      labelIds: ["SENT"],
    });
    expect(history.historyId).toBe(gmail.historyId());
    expect(gmail.sentRaw()).toHaveLength(1);
  });

  test("replaceMessageId swaps in Gmail's own id", async () => {
    const { gmail } = setup({ replaceMessageId: true });
    const sent = await run(gmail.send({ raw: buildMimeSync(outgoing) }));
    const message = parseGmailMessage(await run(gmail.getMessage(sent.id, { format: "full" })));

    expect(message.messageId).toMatch(/@mail\.gmail\.com>$/);
    expect(message.messageId).not.toBe("<out_1@mail.comp.test>");
  });

  test("a message without a Message-ID gets one", async () => {
    const { gmail } = setup();
    const { messageId: _id, ...withoutId } = outgoing;
    const sent = await run(gmail.send({ raw: new TextEncoder().encode(buildMimeSync(withoutId)) }));
    const message = parseGmailMessage(await run(gmail.getMessage(sent.id, { format: "full" })));

    expect(message.messageId).toBe(`<${sent.id}@mail.gmail.com>`);
  });

  test("a delivered reply joins the thread of the message it answers", async () => {
    const { gmail } = setup();
    const sent = await run(gmail.send({ raw: buildMimeSync(outgoing) }));

    const reply = gmail.deliver({
      mail: {
        from: { email: "bob@example.org" },
        to: [{ email: "ada@example.com" }],
        subject: "Re: Proposal",
        text: "Thanks",
        inReplyTo: "<out_1@mail.comp.test>",
        references: ["<out_1@mail.comp.test>"],
      },
    });

    const other = gmail.deliver({
      raw: "From: c@example.org\r\nTo: ada@example.com\r\nSubject: New\r\n\r\nHello",
    });

    expect(reply.threadId).toBe(sent.threadId);
    expect(reply.labelIds).toEqual(["INBOX", "UNREAD"]);
    expect(reply.snippet).toBe("Thanks");
    expect(other.threadId).not.toBe(sent.threadId);

    const ourReply = await run(
      gmail.send({
        raw: buildMimeSync({
          ...outgoing,
          messageId: "<out_2@mail.comp.test>",
          subject: "Re: Proposal",
        }),
        threadId: sent.threadId,
      }),
    );

    expect(ourReply.threadId).toBe(sent.threadId);

    const profile = await run(gmail.getProfile());

    expect(profile).toEqual({
      emailAddress: "ada@example.com",
      messagesTotal: 4,
      threadsTotal: 2,
      historyId: gmail.historyId(),
    });
  });

  test("send refuses an unknown thread and a message without recipients", async () => {
    const { gmail } = setup();

    const unknown = await run(
      Effect.flip(gmail.send({ raw: buildMimeSync(outgoing), threadId: "t-none" })),
    );

    expect(unknown.reason).toBe("not_found");

    const empty = await run(
      Effect.flip(gmail.send({ raw: "From: ada@example.com\r\nSubject: x\r\n\r\nbody" })),
    );

    expect(empty.reason).toBe("invalid");
  });

  test("getMessage formats: metadata filters headers, minimal drops the payload, raw encodes", async () => {
    const { gmail } = setup();
    const sent = await run(gmail.send({ raw: buildMimeSync({ ...outgoing, html: "<p>x</p>" }) }));

    const metadata = await run(
      gmail.getMessage(sent.id, { format: "metadata", metadataHeaders: ["subject", "Message-ID"] }),
    );

    expect(metadata.payload?.headers?.map((entry) => entry.name)).toEqual([
      "Subject",
      "Message-ID",
    ]);
    expect(metadata.payload?.parts).toBeUndefined();
    expect(parseGmailMessage(metadata).text).toBeNull();

    const minimal = await run(gmail.getMessage(sent.id, { format: "minimal" }));

    expect(minimal.payload).toBeUndefined();
    expect(minimal.labelIds).toEqual(["SENT"]);

    const raw = await run(gmail.getMessage(sent.id, { format: "raw" }));

    expect(Buffer.from(raw.raw ?? "", "base64url").toString()).toContain("Subject: Proposal");

    const missing = await run(Effect.flip(gmail.getMessage("nope", { format: "full" })));

    expect(missing.reason).toBe("not_found");
  });

  test("attachments move out of the tree and come back through getAttachment", async () => {
    const { gmail } = setup();
    const content = new Uint8Array([1, 2, 3, 250]);

    const sent = await run(
      gmail.send({
        raw: buildMimeSync({
          ...outgoing,
          attachments: [{ filename: "a.bin", contentType: "application/octet-stream", content }],
        }),
      }),
    );

    const parsed = parseGmailMessage(await run(gmail.getMessage(sent.id, { format: "full" })));
    const attachment = parsed.attachments[0];

    expect(attachment).toMatchObject({ filename: "a.bin", size: 4 });
    expect(attachment?.attachmentId).toBeString();

    const fetched = await run(gmail.getAttachment(sent.id, attachment?.attachmentId ?? ""));

    expect(new Uint8Array(Buffer.from(fetched.data, "base64url"))).toEqual(content);
    expect(
      (await run(Effect.flip(gmail.getAttachment("other", attachment?.attachmentId ?? "")))).reason,
    ).toBe("not_found");
  });

  test("history filters by type and label, pages, and expires", async () => {
    const { gmail } = setup();
    const start = gmail.historyId();
    const first = gmail.deliver({ mail: { ...outgoing, messageId: "<in_1@x>" } });

    gmail.deliver({ mail: { ...outgoing, messageId: "<in_2@x>" } });
    gmail.modifyLabels(first.id, ["STARRED"], ["UNREAD"]);
    gmail.remove(first.id);

    const all = await run(gmail.listHistory({ startHistoryId: start }));

    expect(all.history).toHaveLength(4);

    const added = await run(
      gmail.listHistory({ startHistoryId: start, historyTypes: ["messageAdded"] }),
    );

    expect(added.history?.map((record) => record.messagesAdded?.[0]?.message.id)).toHaveLength(2);

    const labels = await run(
      gmail.listHistory({ startHistoryId: start, historyTypes: ["labelAdded", "labelRemoved"] }),
    );

    expect(labels.history?.[0]?.labelsAdded?.[0]?.labelIds).toEqual(["STARRED"]);
    expect(labels.history?.[0]?.labelsRemoved?.[0]?.labelIds).toEqual(["UNREAD"]);

    const deleted = await run(
      gmail.listHistory({ startHistoryId: start, historyTypes: ["messageDeleted"] }),
    );

    expect(deleted.history?.[0]?.messagesDeleted?.[0]?.message.id).toBe(first.id);

    const page1 = await run(gmail.listHistory({ startHistoryId: start, maxResults: 3 }));

    expect(page1.history).toHaveLength(3);
    expect(page1.nextPageToken).toBeString();

    const page2 = await run(
      gmail.listHistory({
        startHistoryId: start,
        maxResults: 3,
        pageToken: page1.nextPageToken ?? "",
      }),
    );

    expect(page2.history).toHaveLength(1);
    expect(page2.nextPageToken).toBeUndefined();

    const none = await run(gmail.listHistory({ startHistoryId: gmail.historyId() }));

    expect(none.history).toBeUndefined();

    gmail.expireHistoryThrough(String(Number(start) + 2));

    const expired = await run(Effect.flip(gmail.listHistory({ startHistoryId: start })));

    expect(expired).toMatchObject({ reason: "history_expired", status: 404 });
    expect(
      (await run(gmail.listHistory({ startHistoryId: String(Number(start) + 2) }))).history,
    ).toHaveLength(2);
  });

  test("listMessages searches a subset of Gmail's syntax, newest first, with pages", async () => {
    const { gmail, advance } = setup();
    const sent = await run(gmail.send({ raw: buildMimeSync(outgoing) }));

    advance(3 * 86_400_000);

    const inbound = gmail.deliver({
      mail: {
        from: { email: "carol@example.org" },
        to: [{ email: "ada@example.com" }],
        subject: "Hi",
        text: "x",
        messageId: "<in_9@example.org>",
      },
    });

    const spam = gmail.deliver({
      mail: { ...outgoing, messageId: "<s@x>" },
      labelIds: ["SPAM"],
    });

    const ids = async (q: string) =>
      ((await run(gmail.listMessages({ q }))).messages ?? []).map((message) => message.id);

    expect(await ids("rfc822msgid:out_1@mail.comp.test")).toEqual([sent.id]);
    expect(await ids("rfc822msgid:<in_9@example.org>")).toEqual([inbound.id]);
    expect(await ids("in:sent")).toEqual([sent.id]);
    expect(await ids("from:carol@example.org")).toEqual([inbound.id]);
    expect(await ids("to:bob@example.org")).toEqual([sent.id]);
    expect(await ids("newer_than:1d")).toEqual([inbound.id]);
    expect(await ids(`after:${Math.floor(START / 1000) + 60}`)).toEqual([inbound.id]);
    expect(await ids(`before:${Math.floor(START / 1000) + 60}`)).toEqual([sent.id]);
    expect(await ids("")).toEqual([inbound.id, sent.id]);

    const withSpam = await run(gmail.listMessages({ includeSpamTrash: true }));

    expect(withSpam.messages?.[0]?.id).toBe(spam.id);
    expect(
      (await run(gmail.listMessages({ labelIds: ["INBOX"] }))).messages?.map((m) => m.id),
    ).toEqual([inbound.id]);

    const first = await run(gmail.listMessages({ maxResults: 1 }));

    expect(first.messages).toHaveLength(1);
    expect(first.resultSizeEstimate).toBe(2);

    const second = await run(
      gmail.listMessages({ maxResults: 1, pageToken: first.nextPageToken ?? "" }),
    );

    expect(second.messages?.[0]?.id).toBe(sent.id);

    const unknown = await run(Effect.flip(gmail.listMessages({ q: "has:attachment" })));

    expect(unknown.reason).toBe("invalid");
    expect((await run(Effect.flip(gmail.listMessages({ q: "plainword" })))).reason).toBe("invalid");
  });

  test("revoked access fails every call with unauthorized", async () => {
    const { gmail } = setup();

    gmail.revokeAccess();

    const error = await run(Effect.flip(gmail.getProfile()));

    expect(error).toMatchObject({ reason: "unauthorized", status: 401 });
    expect((await run(Effect.flip(gmail.send({ raw: buildMimeSync(outgoing) })))).reason).toBe(
      "unauthorized",
    );
  });

  test("failNext fails one call of one method, and calls are counted", async () => {
    const { gmail } = setup();

    gmail.failNext(
      "listHistory",
      new GmailError({ reason: "rate_limited", status: 429, message: "slow", retryAfter: 5 }),
    );

    const error = await run(Effect.flip(gmail.listHistory({ startHistoryId: gmail.historyId() })));

    expect(error).toMatchObject({ reason: "rate_limited", retryAfter: 5 });
    expect(await run(gmail.listHistory({ startHistoryId: gmail.historyId() }))).toMatchObject({
      historyId: gmail.historyId(),
    });
    expect(gmail.calls()).toEqual({ listHistory: 2 });
  });

  test("listSendAs gives the primary address by default or the configured list", async () => {
    const { gmail } = setup();

    expect(await run(gmail.listSendAs())).toEqual([
      {
        sendAsEmail: "ada@example.com",
        displayName: "Ada",
        isPrimary: true,
        isDefault: true,
        verificationStatus: "accepted",
      },
    ]);

    const aliased = createMemoryGmail({
      address: "ada@example.com",
      now: () => START,
      sendAs: [{ sendAsEmail: "sales@example.com", treatAsAlias: true, signature: "<p>A</p>" }],
    });

    expect((await run(aliased.listSendAs()))[0]?.sendAsEmail).toBe("sales@example.com");
  });

  test("messages() lists stored messages oldest first", async () => {
    const { gmail } = setup();

    await run(gmail.send({ raw: buildMimeSync(outgoing) }));
    gmail.deliver({ mail: { ...outgoing, messageId: "<in@x>" } });

    expect(
      gmail.messages().map((message) => headerValue(message.payload?.headers, "message-id")),
    ).toEqual(["<out_1@mail.comp.test>", "<in@x>"]);
  });
});
