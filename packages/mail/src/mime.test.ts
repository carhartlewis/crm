import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { GmailMessage } from "./gmail.ts";
import {
  buildMime,
  buildMimeSync,
  createMessageId,
  decodeEncodedWords,
  encodeHeaderText,
  encodeQuotedPrintable,
  formatAddress,
  formatDate,
  headerValue,
  MimeError,
  normalizeMessageId,
  type OutgoingMail,
  parseAddressList,
  parseDateHeader,
  parseGmailMessage,
  parseHeaderParams,
  parseMessageIds,
  parseRawMessage,
  replySubject,
  replyThreading,
} from "./mime.ts";

const NOW = Date.UTC(2026, 10, 28, 9, 5, 0);

const counter = () => {
  let count = 0;

  return () => `=_b${++count}`;
};

const options = () => ({ boundary: counter(), now: () => NOW });

const base: OutgoingMail = {
  from: { name: "Ada Lovelace", email: "ada@example.com" },
  to: [{ email: "bob@example.org" }],
  subject: "Hello",
  text: "Hi Bob",
};

/** A built message read back the way Gmail's `full` format gives it. */
function roundTrip(mail: OutgoingMail) {
  return parseGmailMessage({
    id: "m1",
    threadId: "t1",
    payload: parseRawMessage(buildMimeSync(mail, options())),
  });
}

function headersOf(raw: string) {
  return raw.slice(0, raw.indexOf("\r\n\r\n"));
}

async function refusal(mail: OutgoingMail) {
  const error = await Effect.runPromise(Effect.flip(buildMime(mail, options())));

  expect(error).toBeInstanceOf(MimeError);

  return error.message;
}

function b64(value: string | Uint8Array) {
  return Buffer.from(value).toString("base64url");
}

describe("buildMime", () => {
  test("a plain message has the RFC 5322 headers and a quoted-printable body", () => {
    const raw = buildMimeSync(base, options());

    expect(raw).toBe(
      [
        "From: Ada Lovelace <ada@example.com>",
        "To: bob@example.org",
        "Subject: Hello",
        "Date: Sat, 28 Nov 2026 09:05:00 +0000",
        "MIME-Version: 1.0",
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "Hi Bob",
      ].join("\r\n"),
    );
  });

  test("every line ends in CRLF and stays within 78 characters", () => {
    const raw = buildMimeSync(
      {
        ...base,
        to: Array.from({ length: 8 }, (_, index) => ({
          name: `Person Number ${index}`,
          email: `person${index}@example.org`,
        })),
        subject: "Ünïcödé ".repeat(12),
        references: Array.from(
          { length: 6 },
          (_, index) => `<ref-${index}-abcdefghij@example.com>`,
        ),
        text: "x".repeat(300),
      },
      options(),
    );

    expect(raw.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);

    for (const line of raw.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
  });

  test("Cc, Bcc, Reply-To, Message-ID and threading headers", () => {
    const raw = buildMimeSync(
      {
        ...base,
        cc: [{ email: "carol@example.org" }],
        bcc: [{ name: "Dan", email: "dan@example.org" }],
        replyTo: [{ email: "reply@example.com" }],
        messageId: "out_1@mail.example.com",
        inReplyTo: "<parent@example.org>",
        references: ["root@example.org", "<parent@example.org>"],
        headers: [["List-Unsubscribe", "<mailto:unsubscribe@example.com>"]],
      },
      options(),
    );

    const head = headersOf(raw);

    expect(head).toContain("\r\nCc: carol@example.org\r\n");
    expect(head).toContain("\r\nBcc: Dan <dan@example.org>\r\n");
    expect(head).toContain("\r\nReply-To: reply@example.com\r\n");
    expect(head).toContain("\r\nMessage-ID: <out_1@mail.example.com>\r\n");
    expect(head).toContain("\r\nIn-Reply-To: <parent@example.org>\r\n");
    expect(head).toContain("\r\nReferences: <root@example.org> <parent@example.org>\r\n");
    expect(head).toContain("\r\nList-Unsubscribe: <mailto:unsubscribe@example.com>\r\n");

    const parsed = roundTrip({
      ...base,
      bcc: [{ email: "dan@example.org" }],
      messageId: "out_1@mail.example.com",
      inReplyTo: "parent@example.org",
      references: ["root@example.org", "parent@example.org"],
    });

    expect(parsed.messageId).toBe("<out_1@mail.example.com>");
    expect(parsed.inReplyTo).toBe("<parent@example.org>");
    expect(parsed.references).toEqual(["<root@example.org>", "<parent@example.org>"]);
    expect(parsed.bcc).toEqual([{ name: null, email: "dan@example.org" }]);
  });

  test("a non-ASCII subject becomes RFC 2047 words of at most 75 characters", () => {
    const subject = "Réunion d'équipe 📅 — ordre du jour très détaillé pour la semaine prochaine";
    const encoded = encodeHeaderText(subject);

    for (const word of encoded.split(" ")) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
    }

    expect(decodeEncodedWords(encoded)).toBe(subject);
    expect(roundTrip({ ...base, subject }).subject).toBe(subject);
  });

  test("ASCII that looks like an encoded word is encoded too", () => {
    expect(encodeHeaderText("=?x?")).toMatch(/^=\?UTF-8\?B\?/);
    expect(encodeHeaderText("Plain subject")).toBe("Plain subject");
  });

  test("display names are quoted or encoded as needed", () => {
    expect(formatAddress({ email: "a@example.com" })).toBe("a@example.com");
    expect(formatAddress({ name: "Ada", email: "a@example.com" })).toBe("Ada <a@example.com>");
    expect(formatAddress({ name: 'Lovelace, Ada "AL"', email: "a@example.com" })).toBe(
      '"Lovelace, Ada \\"AL\\"" <a@example.com>',
    );
    expect(formatAddress({ name: "Zoë", email: "z@example.com" })).toBe(
      "=?UTF-8?B?Wm/Dqw==?= <z@example.com>",
    );

    const parsed = roundTrip({
      ...base,
      from: { name: "Lovelace, Ada", email: "ada@example.com" },
      to: [
        { name: "Zoë Ñúñez", email: "zoe@example.org" },
        { name: 'Quote "Q" \\ Back', email: "q@example.org" },
      ],
    });

    expect(parsed.from).toEqual({ name: "Lovelace, Ada", email: "ada@example.com" });
    expect(parsed.to).toEqual([
      { name: "Zoë Ñúñez", email: "zoe@example.org" },
      { name: 'Quote "Q" \\ Back', email: "q@example.org" },
    ]);
  });

  test("text and HTML become multipart/alternative", () => {
    const raw = buildMimeSync({ ...base, html: "<p>Hi <b>Bob</b></p>" }, options());

    expect(raw).toContain('Content-Type: multipart/alternative; boundary="=_b1"');
    expect(raw).toContain("--=_b1\r\nContent-Type: text/plain");
    expect(raw).toContain("--=_b1\r\nContent-Type: text/html");
    expect(raw).toContain("--=_b1--");

    const parsed = roundTrip({ ...base, text: "Héllo\nBob", html: "<p>Héllo</p>" });

    expect(parsed.text).toBe("Héllo\r\nBob");
    expect(parsed.html).toBe("<p>Héllo</p>");
  });

  test("an HTML-only message is a single text/html part", () => {
    const { text: _text, ...rest } = base;
    const raw = buildMimeSync({ ...rest, html: "<p>x</p>" }, options());

    expect(raw).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(raw).not.toContain("multipart");
  });

  test("attachments go in multipart/mixed and come back byte for byte", () => {
    const pdf = new Uint8Array(Array.from({ length: 300 }, (_, index) => index % 256));
    const png = new Uint8Array([137, 80, 78, 71]);

    const raw = buildMimeSync(
      {
        ...base,
        html: '<img src="cid:logo@comp">',
        attachments: [
          { filename: "Angebot März.pdf", contentType: "application/pdf", content: pdf },
          { filename: "logo.png", contentType: "image/png", content: png, contentId: "logo@comp" },
        ],
      },
      options(),
    );

    expect(raw).toContain('Content-Type: multipart/mixed; boundary="=_b2"');
    expect(raw).toContain("filename*=UTF-8''Angebot%20M%C3%A4rz.pdf");
    expect(raw).toContain("Content-ID: <logo@comp>");

    for (const line of raw.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);

    const payload = parseRawMessage(raw);
    const parsed = parseGmailMessage({ id: "m1", threadId: "t1", payload });

    expect(parsed.text).toBe("Hi Bob");
    expect(parsed.html).toBe('<img src="cid:logo@comp">');
    expect(
      parsed.attachments.map(({ filename, mimeType, size, inline, contentId }) => ({
        filename,
        mimeType,
        size,
        inline,
        contentId,
      })),
    ).toEqual([
      {
        filename: "Angebot März.pdf",
        mimeType: "application/pdf",
        size: 300,
        inline: false,
        contentId: null,
      },
      {
        filename: "logo.png",
        mimeType: "image/png",
        size: 4,
        inline: true,
        contentId: "logo@comp",
      },
    ]);

    const pdfPart = payload.parts?.[1];

    expect(pdfPart?.partId).toBe("1");
    expect(new Uint8Array(Buffer.from(pdfPart?.body?.data ?? "", "base64url"))).toEqual(pdf);
    expect(payload.parts?.[0]?.parts?.[1]?.partId).toBe("0.1");
  });

  test("refuses header injection, bad addresses, structural headers and empty messages", async () => {
    const message = refusal;

    expect(await message({ ...base, subject: "Hi\r\nBcc: evil@example.com" })).toContain(
      "line break",
    );
    expect(await message({ ...base, from: { name: "A\nB", email: "a@example.com" } })).toContain(
      "line break",
    );
    expect(await message({ ...base, to: [{ email: "not an address" }] })).toContain(
      "not an email address",
    );
    expect(await message({ ...base, to: [{ email: "a@example.com>\r\nX: y" }] })).toContain(
      "line break",
    );
    expect(await message({ ...base, headers: [["Bcc", "evil@example.com"]] })).toContain(
      "its own field",
    );
    expect(await message({ ...base, headers: [["Bad Name", "x"]] })).toContain("not a header name");
    expect(await message({ ...base, headers: [["X-Note", "a\r\nb"]] })).toContain("line break");
    expect(await message({ ...base, to: [] })).toContain("no recipients");

    const { text: _text, ...noBody } = base;

    expect(await message(noBody)).toContain("no body");
    expect(await message({ ...base, messageId: "has space@x" })).toContain("not a Message-ID");
    expect(
      await message({
        ...base,
        attachments: [
          { filename: "a", contentType: "text/plain\r\nX: y", content: new Uint8Array() },
        ],
      }),
    ).toContain("line break");
  });

  test("refuses control characters in addresses and Message-IDs", async () => {
    expect(await refusal({ ...base, to: [{ email: "a\x01b@example.com" }] })).toContain(
      "not an email address",
    );
    expect(await refusal({ ...base, messageId: "a\x01b@example.com" })).toContain(
      "not a Message-ID",
    );
    expect(await refusal({ ...base, inReplyTo: "a\0b@example.com" })).toContain("line break");
    expect(await refusal({ ...base, references: ["ünï@example.com"] })).toContain(
      "not a Message-ID",
    );
  });

  test("never writes a continuation line of only white space", () => {
    const raw = buildMimeSync({ ...base, subject: `${"word ".repeat(15)}    tail` }, options());
    const lines = headersOf(raw).split("\r\n");

    expect(lines.some((line) => /^\s+$/.test(line))).toBe(false);
    expect(roundTrip({ ...base, subject: "two  spaces" }).subject).toBe("two  spaces");
  });

  test("a Subject word too long to fold is encoded, and still reads back", () => {
    const subject = `See https://example.com/${"x".repeat(150)}`;
    const raw = buildMimeSync({ ...base, subject }, options());

    for (const line of headersOf(raw).split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
    expect(roundTrip({ ...base, subject }).subject).toBe(subject);
  });

  test("refuses a header line over 998 characters and a file name that is too long", async () => {
    expect(
      await refusal({
        ...base,
        headers: [["X-Long", `<https://example.com/${"x".repeat(1000)}>`]],
      }),
    ).toContain("998");
    expect(
      await refusal({
        ...base,
        attachments: [
          {
            filename: `${"é".repeat(200)}.pdf`,
            contentType: "application/pdf",
            content: new Uint8Array(),
          },
        ],
      }),
    ).toContain("too long");
  });

  test("a Bcc-only message is allowed", async () => {
    const raw = await Effect.runPromise(
      buildMime({ ...base, to: [], bcc: [{ email: "b@example.org" }] }, options()),
    );

    expect(raw).not.toContain("\r\nTo:");
    expect(raw).toContain("\r\nBcc: b@example.org");
  });
});

describe("quoted-printable", () => {
  test("encodes '=', trailing spaces, non-ASCII and wraps at 76 characters", () => {
    expect(encodeQuotedPrintable("a=b")).toBe("a=3Db");
    expect(encodeQuotedPrintable("end \nnext")).toBe("end=20\r\nnext");
    expect(encodeQuotedPrintable("é")).toBe("=C3=A9");

    const long = encodeQuotedPrintable("é".repeat(40));

    for (const line of long.split("\r\n")) expect(line.length).toBeLessThanOrEqual(76);

    expect(
      long
        .split("\r\n")
        .slice(0, -1)
        .every((line) => line.endsWith("=")),
    ).toBe(true);
  });

  test("round-trips through the raw parser", () => {
    const text = `${"Lorem ipsum dolor sit amet, ".repeat(10)}\nZweite Zeile: Größe = 5 `;
    const parsed = roundTrip({ ...base, text });

    expect(parsed.text).toBe(text.replaceAll("\n", "\r\n"));
  });
});

describe("threading helpers", () => {
  test("a reply references the parent's chain and the parent", () => {
    expect(replyThreading({ messageId: "<p@x>", references: ["<root@x>", "<mid@x>"] })).toEqual({
      inReplyTo: "<p@x>",
      references: ["<root@x>", "<mid@x>", "<p@x>"],
    });
    expect(replyThreading({ messageId: "<p@x>", inReplyTo: "<root@x>", references: [] })).toEqual({
      inReplyTo: "<p@x>",
      references: ["<root@x>", "<p@x>"],
    });
    expect(replyThreading({ messageId: null, references: [] })).toEqual({ references: [] });
  });

  test("replySubject adds Re: once", () => {
    expect(replySubject("Pricing")).toBe("Re: Pricing");
    expect(replySubject("RE: Pricing")).toBe("RE: Pricing");
    expect(replySubject("re : Pricing")).toBe("re : Pricing");
  });

  test("createMessageId uses the domain and the random part", () => {
    expect(createMessageId("mail.example.com", () => "out_abc")).toBe("<out_abc@mail.example.com>");
    expect(createMessageId("x.com")).toMatch(/^<[0-9a-f]{32}@x\.com>$/);
  });

  test("formatDate is RFC 5322 in UTC", () => {
    expect(formatDate(Date.UTC(2026, 0, 3, 4, 5, 6))).toBe("Sat, 03 Jan 2026 04:05:06 +0000");
  });
});

describe("header parsing", () => {
  test("parseAddressList reads names, comments, groups and encoded words", () => {
    expect(
      parseAddressList(
        '"Smith, \\"JJ\\"" <jj@example.com>, plain@example.com, bob@example.com (Bob B), ' +
          "Team: a@example.com, b@example.com;, =?ISO-8859-1?Q?Andr=E9?= <andre@example.fr>, " +
          "not-an-address, <only@example.com>",
      ),
    ).toEqual([
      { name: 'Smith, "JJ"', email: "jj@example.com" },
      { name: null, email: "plain@example.com" },
      { name: "Bob B", email: "bob@example.com" },
      { name: null, email: "a@example.com" },
      { name: null, email: "b@example.com" },
      { name: "André", email: "andre@example.fr" },
      { name: null, email: "only@example.com" },
    ]);
    expect(parseAddressList(null)).toEqual([]);
    expect(parseAddressList("Undisclosed recipients:;")).toEqual([]);
  });

  test("decodeEncodedWords handles Q, B, charsets and split characters", () => {
    expect(decodeEncodedWords("=?utf-8?q?Caf=C3=A9_au_lait?=")).toBe("Café au lait");
    expect(decodeEncodedWords("=?ISO-8859-1?B?UOhyZQ==?= Noël")).toBe("Père Noël");
    expect(decodeEncodedWords("=?UTF-8?B?w6k=?= =?UTF-8?B?w6k=?=")).toBe("éé");
    // "é" (C3 A9) split across two words.
    expect(decodeEncodedWords("=?UTF-8?Q?=C3?= =?UTF-8?Q?=A9?=")).toBe("é");
    expect(decodeEncodedWords("Re: =?UTF-8?B?w6k=?= ok")).toBe("Re: é ok");
    expect(decodeEncodedWords("=?unknown-charset?Q?abc?=")).toBe("abc");
  });

  test("Message-IDs", () => {
    expect(normalizeMessageId(" abc@x.com ")).toBe("<abc@x.com>");
    expect(normalizeMessageId("<ABC@X.com>")).toBe("<ABC@X.com>");
    expect(normalizeMessageId("")).toBeNull();
    expect(normalizeMessageId("a b@x")).toBeNull();
    expect(parseMessageIds("<a@x>\r\n <b@y> <c@z>")).toEqual(["<a@x>", "<b@y>", "<c@z>"]);
    expect(parseMessageIds("a@x, b@y")).toEqual(["<a@x>", "<b@y>"]);
    expect(parseMessageIds(undefined)).toEqual([]);
  });

  test("parseDateHeader", () => {
    expect(parseDateHeader("Sat, 28 Nov 2026 09:05:00 +0000 (UTC)")).toBe(NOW);
    expect(parseDateHeader("not a date")).toBeNull();
  });

  test("parseHeaderParams joins RFC 2231 continuations", () => {
    const parsed = parseHeaderParams(
      "attachment; filename*0*=UTF-8''Gr%C3%B6%C3%9Fe; filename*1*=%20Liste.txt; size=10",
    );

    expect(parsed.value).toBe("attachment");
    expect(parsed.params.get("filename")).toBe("Größe Liste.txt");
    expect(parsed.params.get("size")).toBe("10");
    expect(parseHeaderParams('text/plain; charset="iso-8859-1"').params.get("charset")).toBe(
      "iso-8859-1",
    );
  });

  test("headerValue is case-insensitive and takes the first", () => {
    const headers = [
      { name: "Received", value: "one" },
      { name: "received", value: "two" },
    ];

    expect(headerValue(headers, "RECEIVED")).toBe("one");
    expect(headerValue(headers, "x")).toBeNull();
  });
});

describe("parseGmailMessage", () => {
  const message: GmailMessage = {
    id: "18c1",
    threadId: "18c0",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "Hello there",
    historyId: "9876",
    internalDate: "1795856700000",
    payload: {
      partId: "",
      mimeType: "multipart/mixed",
      filename: "",
      headers: [
        { name: "From", value: "=?UTF-8?Q?Bj=C3=B6rn?= <bjorn@example.se>" },
        { name: "To", value: "Ada <ada@example.com>, team@example.com" },
        { name: "Cc", value: "carol@example.org" },
        { name: "Subject", value: "=?UTF-8?B?UHLDpHNlbnRhdGlvbg==?=" },
        { name: "Date", value: "Sat, 28 Nov 2026 09:05:00 +0000" },
        { name: "Message-ID", value: "<CAF123@mail.gmail.com>" },
        { name: "In-Reply-To", value: "<out_1@mail.example.com>" },
        { name: "References", value: "<root@example.com> <out_1@mail.example.com>" },
      ],
      body: { size: 0 },
      parts: [
        {
          partId: "0",
          mimeType: "multipart/alternative",
          filename: "",
          headers: [{ name: "Content-Type", value: "multipart/alternative; boundary=x" }],
          body: { size: 0 },
          parts: [
            {
              partId: "0.0",
              mimeType: "text/plain",
              filename: "",
              headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }],
              body: { size: 7, data: b64(new Uint8Array([72, 101, 106, 32, 100, 229, 33])) },
            },
            {
              partId: "0.1",
              mimeType: "text/html",
              filename: "",
              headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }],
              body: { size: 13, data: b64("<p>Hej då!</p>") },
            },
          ],
        },
        {
          partId: "1",
          mimeType: "application/pdf",
          filename: "deck.pdf",
          headers: [
            { name: "Content-Type", value: 'application/pdf; name="deck.pdf"' },
            { name: "Content-Disposition", value: 'attachment; filename="deck.pdf"' },
          ],
          body: { attachmentId: "ANGjdJ8", size: 52000 },
        },
        {
          partId: "2",
          mimeType: "image/png",
          filename: "sig.png",
          headers: [
            { name: "Content-Type", value: "image/png" },
            { name: "Content-ID", value: "<sig@local>" },
          ],
          body: { attachmentId: "ANGjdJ9", size: 1200 },
        },
      ],
    },
  };

  test("reads addresses, threading, bodies in their charset and attachments", () => {
    const parsed = parseGmailMessage(message);

    expect(parsed).toMatchObject({
      id: "18c1",
      threadId: "18c0",
      labelIds: ["INBOX", "UNREAD"],
      snippet: "Hello there",
      historyId: "9876",
      internalDate: 1795856700000,
      messageId: "<CAF123@mail.gmail.com>",
      inReplyTo: "<out_1@mail.example.com>",
      references: ["<root@example.com>", "<out_1@mail.example.com>"],
      subject: "Präsentation",
      from: { name: "Björn", email: "bjorn@example.se" },
      to: [
        { name: "Ada", email: "ada@example.com" },
        { name: null, email: "team@example.com" },
      ],
      cc: [{ name: null, email: "carol@example.org" }],
      bcc: [],
      date: NOW,
      text: "Hej då!",
      html: "<p>Hej då!</p>",
    });
    expect(parsed.attachments).toEqual([
      {
        partId: "1",
        filename: "deck.pdf",
        mimeType: "application/pdf",
        size: 52000,
        attachmentId: "ANGjdJ8",
        contentId: null,
        inline: false,
      },
      {
        partId: "2",
        filename: "sig.png",
        mimeType: "image/png",
        size: 1200,
        attachmentId: "ANGjdJ9",
        contentId: "sig@local",
        inline: true,
      },
    ]);
  });

  test("a metadata message has headers but no bodies", () => {
    const { parts: _parts, ...head } = message.payload ?? {};

    const parsed = parseGmailMessage({
      ...message,
      payload: { ...head, mimeType: "multipart/mixed" },
    });

    expect(parsed.subject).toBe("Präsentation");
    expect(parsed.text).toBeNull();
    expect(parsed.html).toBeNull();
    expect(parsed.attachments).toEqual([]);
  });

  test("a minimal message without a payload is empty but valid", () => {
    expect(parseGmailMessage({ id: "a", threadId: "b" })).toMatchObject({
      messageId: null,
      subject: "",
      from: null,
      to: [],
      internalDate: null,
      text: null,
    });
  });

  test("a single-part text message", () => {
    const parsed = parseGmailMessage({
      id: "a",
      threadId: "b",
      payload: { mimeType: "text/plain", body: { size: 2, data: b64("Hi") } },
    });

    expect(parsed.text).toBe("Hi");
    expect(parsed.html).toBeNull();
  });
});

describe("parseRawMessage", () => {
  test("parses folded headers, raw UTF-8 headers, base64 and 8bit parts", () => {
    const raw = [
      "From: Ada <ada@example.com>",
      "Subject: A long subject that",
      " continues here",
      "X-Name: Zoë",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "This is the preamble.",
      "--outer",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      "Grüße",
      "--outer",
      'Content-Type: application/octet-stream; name="data.bin"',
      "Content-Transfer-Encoding: base64",
      "",
      "AAEC",
      "/w==",
      "--outer--",
      "epilogue",
    ].join("\r\n");

    const payload = parseRawMessage(raw);

    expect(headerValue(payload.headers, "subject")).toBe("A long subject that continues here");
    expect(headerValue(payload.headers, "x-name")).toBe("Zoë");
    expect(payload.parts).toHaveLength(2);

    const parsed = parseGmailMessage({ id: "a", threadId: "b", payload });

    expect(parsed.text).toBe("Grüße");
    expect(parsed.attachments[0]).toMatchObject({ filename: "data.bin", size: 4 });
    expect(new Uint8Array(Buffer.from(payload.parts?.[1]?.body?.data ?? "", "base64url"))).toEqual(
      new Uint8Array([0, 1, 2, 255]),
    );
  });

  test("a message with LF line ends and no Content-Type is text/plain", () => {
    const payload = parseRawMessage("Subject: x\n\nbody\n");

    expect(payload.mimeType).toBe("text/plain");
    expect(parseGmailMessage({ id: "a", threadId: "b", payload }).text).toBe("body\n");
  });
});
