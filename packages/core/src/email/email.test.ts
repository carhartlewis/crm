import { describe, expect, test } from "bun:test";
import {
  accountKindFor,
  associationsFor,
  attributeOwner,
  conversationKey,
  EMAIL_DIRECTIONS,
  EmailAddress,
  EmailAddressFromString,
  EmailDirection,
  isNeverLogged,
  loggableAddresses,
  MailboxStatus,
  MessageId,
  NamedAddress,
  NeverLogPattern,
  normaliseAddress,
  normaliseMessageId,
  normaliseNeverLogPattern,
  OutboundEmailStatus,
  parentMessageIds,
  parseMessageIds,
  parseNamedAddress,
  replyReferences,
  sendLimitFor,
  toEmailAddress,
} from "@comp/core/email";
import { Schema } from "effect";
import contract from "../prisma/contract.json";

describe("normaliseAddress", () => {
  test("trims, strips brackets and lower-cases", () => {
    expect(normaliseAddress("  Ada@Acme.COM ")).toBe("ada@acme.com");
    expect(normaliseAddress("<ada@acme.com>")).toBe("ada@acme.com");
    expect(normaliseAddress("mailto:Ada@acme.com")).toBe("ada@acme.com");
  });

  test("rejects what is not a plain address", () => {
    for (const input of [
      "",
      "ada",
      "ada@acme",
      "a b@acme.com",
      "Ada <ada@acme.com>",
      "@acme.com",
    ]) {
      expect(normaliseAddress(input)).toBeNull();
    }
  });
});

describe("parseNamedAddress", () => {
  test("reads a display name and an address", () => {
    expect(parseNamedAddress("Ada Lovelace <Ada@Acme.com>")).toEqual({
      name: "Ada Lovelace",
      address: toEmailAddress("ada@acme.com"),
    });
    expect(parseNamedAddress('"Lovelace, Ada" <ada@acme.com>')?.name).toBe("Lovelace, Ada");
    expect(parseNamedAddress("ada@acme.com")).toEqual({ address: toEmailAddress("ada@acme.com") });
    expect(parseNamedAddress("Ada <not an address>")).toBeNull();
  });
});

describe("address schemas", () => {
  test("EmailAddressFromString decodes any spelling to the canonical form", () => {
    const decode = Schema.decodeUnknownSync(EmailAddressFromString);

    expect(decode(" <Ada@Acme.com> ")).toBe(toEmailAddress("ada@acme.com"));
    expect(() => decode("not an address")).toThrow();
    expect(() => decode(42)).toThrow();
  });

  test("EmailAddress accepts only canonical addresses", () => {
    expect(Schema.is(EmailAddress)("ada@acme.com")).toBe(true);
    expect(Schema.is(EmailAddress)("Ada@acme.com")).toBe(false);
  });

  test("NamedAddress normalises its address", () => {
    expect(
      Schema.decodeUnknownSync(NamedAddress)({ name: "Ada", address: "ADA@acme.com" }),
    ).toEqual({ name: "Ada", address: toEmailAddress("ada@acme.com") });
  });
});

describe("normaliseMessageId", () => {
  test("adds brackets, removes folding and lower-cases the domain only", () => {
    expect(normaliseMessageId("CAF=x1Y@Mail.Gmail.com")).toBe("<CAF=x1Y@mail.gmail.com>");
    expect(normaliseMessageId(" <abc@HOST.example>\r\n")).toBe("<abc@host.example>");
    expect(normaliseMessageId("<abc\r\n @host>")).toBe("<abc@host>");
  });

  test("rejects empty and malformed ids", () => {
    for (const input of ["", "<>", "no-at-sign", "<@host>", "<left@>", "<a<b@host>"]) {
      expect(normaliseMessageId(input)).toBeNull();
    }
  });

  test("MessageId accepts only canonical ids", () => {
    expect(Schema.is(MessageId)("<a@host>")).toBe(true);
    expect(Schema.is(MessageId)("a@host")).toBe(false);
  });
});

describe("conversations", () => {
  test("parseMessageIds keeps header order and drops duplicates and junk", () => {
    expect(parseMessageIds("<a@H.com> <b@h.com>\r\n <a@h.com> <bad>")).toEqual([
      "<a@h.com>",
      "<b@h.com>",
    ]);
    expect(parseMessageIds("a@h.com b@h.com")).toEqual(["<a@h.com>", "<b@h.com>"]);
    expect(parseMessageIds(null)).toEqual([]);
  });

  test("the key is the first reference, else In-Reply-To, else the own id", () => {
    expect(
      conversationKey({ messageId: "<c@h>", inReplyTo: "<b@h>", references: "<a@h> <b@h>" }),
    ).toBe("<a@h>");
    expect(conversationKey({ messageId: "<c@h>", inReplyTo: "<b@h>" })).toBe("<b@h>");
    expect(conversationKey({ messageId: "c@H" })).toBe("<c@h>");
    expect(conversationKey({ messageId: "" })).toBeNull();
  });

  test("a reply and its parent share a key", () => {
    const root = { messageId: "<root@h>" };
    const reply = { messageId: "<r1@h>", inReplyTo: "<root@h>", references: "<root@h>" };

    const second = {
      messageId: "<r2@h>",
      inReplyTo: "<r1@h>",
      references: replyReferences(reply).join(" "),
    };

    expect(conversationKey(root)).toBe("<root@h>");
    expect(conversationKey(reply)).toBe("<root@h>");
    expect(conversationKey(second)).toBe("<root@h>");
  });

  test("parentMessageIds lists In-Reply-To and References without the own id", () => {
    expect(
      parentMessageIds({ messageId: "<c@h>", inReplyTo: "<b@h>", references: "<a@h> <b@h> <c@h>" }),
    ).toEqual(["<b@h>", "<a@h>"]);
  });

  test("replyReferences appends the parent id", () => {
    expect(replyReferences({ messageId: "<b@h>", references: "<a@h>" })).toEqual([
      "<a@h>",
      "<b@h>",
    ]);
    expect(replyReferences({ messageId: "<b@h>", inReplyTo: "<a@h>" })).toEqual(["<a@h>", "<b@h>"]);
    expect(replyReferences({ messageId: "<a@h>" })).toEqual(["<a@h>"]);
  });
});

describe("never-log list", () => {
  test("normalises entries to an address or *@domain", () => {
    expect(normaliseNeverLogPattern(" Boss@Acme.com ")).toEqual({
      ok: true,
      pattern: "boss@acme.com",
    });
    expect(normaliseNeverLogPattern("*@ACME.com")).toEqual({ ok: true, pattern: "*@acme.com" });
    expect(normaliseNeverLogPattern("@acme.com")).toEqual({ ok: true, pattern: "*@acme.com" });
    expect(normaliseNeverLogPattern("acme.com")).toEqual({ ok: true, pattern: "*@acme.com" });

    for (const input of ["", "acme", "*@acme", "a@b@c.com", "*.acme.com"]) {
      expect(normaliseNeverLogPattern(input).ok).toBe(false);
    }
  });

  test("NeverLogPattern accepts only canonical entries", () => {
    expect(Schema.is(NeverLogPattern)("*@acme.com")).toBe(true);
    expect(Schema.is(NeverLogPattern)("acme.com")).toBe(false);
  });

  test("matches exact addresses and whole domains, ignoring case", () => {
    const list = ["Boss@Acme.com", "*@Internal.io"];

    expect(isNeverLogged("boss@acme.com", list)).toBe(true);
    expect(isNeverLogged("BOSS@ACME.COM", list)).toBe(true);
    expect(isNeverLogged("anyone@internal.io", list)).toBe(true);
    expect(isNeverLogged("Someone@INTERNAL.IO", list)).toBe(true);
    expect(isNeverLogged("other@acme.com", list)).toBe(false);
    expect(isNeverLogged("a@sub.internal.io", list)).toBe(false);
    expect(isNeverLogged("a@notinternal.io", list)).toBe(false);
    expect(isNeverLogged("not an address", ["*@internal.io"])).toBe(false);
    expect(isNeverLogged("a@acme.com", [])).toBe(false);
  });

  test("an email still logs to recipients who are not listed", () => {
    expect(
      loggableAddresses(["me@ours.com", "Ada@Client.com", "ada@client.com", "x"], ["*@ours.com"]),
    ).toEqual(["ada@client.com"]);
  });
});

describe("attributeOwner", () => {
  const users = [
    { userId: "u1", addresses: ["ada@ours.com", "Sales@Ours.com"] },
    { userId: "u2", addresses: ["bob@ours.com"] },
  ];

  test("one user on the email gets credit", () => {
    expect(attributeOwner({ participants: ["ADA@ours.com", "c@client.com"], users })).toBe("u1");
  });

  test("an alias counts as the user's address", () => {
    expect(attributeOwner({ participants: ["sales@ours.com", "c@client.com"], users })).toBe("u1");
  });

  test("several users on the email give credit to the contact owner", () => {
    const participants = ["ada@ours.com", "bob@ours.com", "c@client.com"];

    expect(attributeOwner({ participants, users, contactOwnerId: "u3" })).toBe("u3");
    expect(attributeOwner({ participants, users, contactOwnerId: null })).toBeNull();
  });

  test("no user on the email gives no owner", () => {
    expect(attributeOwner({ participants: ["c@client.com"], users })).toBeNull();
  });
});

const deal = (id: string, stage: string, createdAt: string, archivedAt: string | null = null) => ({
  id,
  stage,
  createdAt,
  archivedAt,
});

describe("associationsFor", () => {
  const contact = {
    companyId: "com_1",
    deals: [
      deal("d1", "demo_booked", "2026-01-01"),
      deal("d2", "qualified_to_buy", "2026-02-01"),
      deal("d3", "closed_won", "2026-03-01"),
      deal("d4", "closed_lost", "2026-04-01"),
      deal("d5", "contract_sent", "2026-05-01"),
      deal("d6", "demo_booked", "2026-06-01", "2026-07-01"),
      deal("d7", "decision_maker_bought_in", "2026-07-01"),
      deal("d8", "demo_booked", "2026-08-01"),
      deal("d9", "unqualified_to_buy", "2026-09-01"),
      deal("d10", "demo_booked", "2026-10-01"),
    ],
  };

  test("default: primary company and the 5 most recent open deals", () => {
    expect(associationsFor(contact)).toEqual({
      companyIds: ["com_1"],
      dealIds: ["d10", "d8", "d7", "d5", "d2"],
    });
  });

  test("other policies", () => {
    expect(associationsFor(contact, "primary_company")).toEqual({
      companyIds: ["com_1"],
      dealIds: [],
    });
    expect(associationsFor(contact, "none")).toEqual({ companyIds: [], dealIds: [] });
  });

  test("a contact without a company or deals logs to neither", () => {
    expect(associationsFor({ companyId: null, deals: [] })).toEqual({
      companyIds: [],
      dealIds: [],
    });
  });

  test("accepts Date values", () => {
    const deals = [
      { id: "a", stage: "demo_booked", archivedAt: null, createdAt: new Date("2026-01-01") },
      { id: "b", stage: "demo_booked", archivedAt: null, createdAt: new Date("2026-02-01") },
    ];

    expect(associationsFor({ companyId: null, deals }).dealIds).toEqual(["b", "a"]);
  });
});

describe("send limits", () => {
  test("free Gmail and Workspace limits", () => {
    expect(sendLimitFor("gmail")).toBe(350);
    expect(sendLimitFor("workspace")).toBe(1000);
  });

  test("a hosted domain means Workspace", () => {
    expect(accountKindFor("acme.com")).toBe("workspace");
    expect(accountKindFor(undefined)).toBe("gmail");
    expect(accountKindFor(" ")).toBe("gmail");
  });
});

describe("stored values", () => {
  test("decode only the values the columns hold", () => {
    expect(Schema.decodeUnknownSync(MailboxStatus)("needs_reconnect")).toBe("needs_reconnect");
    expect(
      EMAIL_DIRECTIONS.map((value) => Schema.decodeUnknownSync(EmailDirection)(value)),
    ).toEqual(["inbound", "outbound"]);
    expect(Schema.decodeUnknownSync(OutboundEmailStatus)("unknown")).toBe("unknown");
    expect(() => Schema.decodeUnknownSync(MailboxStatus)("revoked")).toThrow();
    expect(() => Schema.decodeUnknownSync(OutboundEmailStatus)("scheduled")).toThrow();
  });

  test("every column default is one of its values", () => {
    const tables = contract.storage.namespaces.public.entries.table;

    expect(Schema.is(MailboxStatus)(tables.mailbox.columns.status.default.value)).toBe(true);
    expect(Schema.is(OutboundEmailStatus)(tables.outbound_email.columns.status.default.value)).toBe(
      true,
    );
  });
});

const foreignKey = (
  table: { foreignKeys: readonly { source: { columns: readonly string[] } }[] },
  columns: string,
) => table.foreignKeys.find((key) => key.source.columns.join(",") === columns);

describe("mailbox table (ADR 0041)", () => {
  const tables = contract.storage.namespaces.public.entries.table;
  const mailbox = tables.mailbox;
  const uniques = mailbox.uniques.map((unique) => unique.columns.join(","));

  test("is one per better-auth Google account, and goes with it", () => {
    expect(uniques).toContain("account_id");
    // better-auth links a Google account to one user, so a Google account has one mailbox.
    expect(uniques).toContain("google_sub");
    expect(foreignKey(mailbox, "account_id")).toMatchObject({
      onDelete: "cascade",
      target: { tableName: "account", columns: ["id"] },
    });
  });

  test("is not tied to a workspace or to a connection", () => {
    const columns = Object.keys(mailbox.columns);

    expect(columns).not.toContain("workspace_id");
    expect(columns).not.toContain("connection_id");
  });

  test("holds no tokens, so a shape of it can never leak one", () => {
    const columns = Object.keys(mailbox.columns);

    for (const secret of ["credentials", "access_token", "refresh_token", "id_token"]) {
      expect(columns).not.toContain(secret);
    }
  });

  test("keys where a message sits on the mailbox, the Gmail message id and the workspace", () => {
    const placement = tables.mailbox_message;

    expect(placement.primaryKey.columns).toEqual([
      "mailbox_id",
      "gmail_message_id",
      "workspace_id",
    ]);
  });

  test("a placement and its message belong to the same workspace", () => {
    expect(foreignKey(tables.mailbox_message, "email_message_id,workspace_id")).toMatchObject({
      onDelete: "cascade",
      target: { tableName: "email_message", columns: ["id", "workspace_id"] },
    });
  });
});
