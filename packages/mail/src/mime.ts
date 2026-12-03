/**
 * RFC 5322 / MIME for Gmail, server-only.
 *
 * - `buildMime` makes the message the CRM sends with `messages.send`: a From display name,
 *   To/Cc/Bcc, an RFC 2047 Subject, threading headers, `multipart/alternative` text + HTML and
 *   attachments. Every header value is checked for CR/LF, so input cannot add headers.
 * - `parseGmailMessage` reads a `format: "full"` (or `"metadata"`) Gmail message: addresses,
 *   Message-ID and threading headers, the text and HTML bodies, and the attachment list.
 * - `parseRawMessage` turns raw RFC 5322 bytes into Gmail's part tree (the memory Gmail uses it).
 */
import { Effect, Schema } from "effect";
import {
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  decodeText,
  isPrintableAscii,
  toBytes,
} from "./encoding.ts";
import type { GmailHeader, GmailMessage, GmailMessagePart } from "./gmail.ts";

export interface MailAddress {
  readonly name?: string | null | undefined;
  readonly email: string;
}

export interface MailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Uint8Array;
  /** For an inline image the HTML shows as `cid:<contentId>`. */
  readonly contentId?: string;
}

export interface OutgoingMail {
  readonly from: MailAddress;
  readonly to: ReadonlyArray<MailAddress>;
  readonly cc?: ReadonlyArray<MailAddress>;
  /** Gmail delivers to Bcc and removes the header from the copies it delivers. */
  readonly bcc?: ReadonlyArray<MailAddress>;
  readonly replyTo?: ReadonlyArray<MailAddress>;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  /** With or without angle brackets. Gmail may replace it (still to verify with a live send). */
  readonly messageId?: string;
  readonly inReplyTo?: string;
  readonly references?: ReadonlyArray<string>;
  /** Epoch milliseconds or a Date. Defaults to the injected clock. */
  readonly date?: Date | number;
  /** Extra headers, such as `List-Unsubscribe`. Structural headers are refused here. */
  readonly headers?: ReadonlyArray<readonly [name: string, value: string]>;
  readonly attachments?: ReadonlyArray<MailAttachment>;
}

export interface BuildMimeOptions {
  /** Makes each multipart boundary. Defaults to random. Inject it for stable test output. */
  readonly boundary?: () => string;
  /** Epoch milliseconds for the Date header when `mail.date` is not set. */
  readonly now?: () => number;
}

export class MimeError extends Schema.TaggedError<MimeError>()("MimeError", {
  message: Schema.String,
}) {}

const CRLF = "\r\n";
const LINE_LIMIT = 76;

/** Headers `buildMime` writes itself. `headers` may not set them. */
const STRUCTURAL_HEADERS = new Set([
  "from",
  "to",
  "cc",
  "bcc",
  "reply-to",
  "subject",
  "date",
  "message-id",
  "in-reply-to",
  "references",
  "mime-version",
  "content-type",
  "content-transfer-encoding",
  "content-disposition",
  "content-id",
  "sender",
  "return-path",
]);

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const HEADER_NAME = /^[!-9;-~]+$/;
const ATOM_PHRASE = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]+$/;

function fail(message: string): never {
  throw new MimeError({ message });
}

function assertNoLineBreak(label: string, value: string) {
  if (/[\r\n\0]/.test(value)) fail(`${label} contains a line break.`);
}

function hasControlCharacter(value: string) {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);

    return code < 0x20 || code === 0x7f;
  });
}

/** RFC 5322 §2.1.1: no line may be longer than 998 characters. */
const HARD_LINE_LIMIT = 998;

// --- Header encoding ------------------------------------------------------------------------

/**
 * RFC 2047 encoded words (`=?UTF-8?B?…?=`), each at most 75 characters, never splitting a
 * character. Plain printable ASCII stays as it is.
 */
export function encodeHeaderText(value: string): string {
  if (isPrintableAscii(value) && !value.includes("=?")) return value;

  return encodedWords(value);
}

/**
 * The Subject as `encodeHeaderText` writes it, but also encoded when one word is too long to
 * fold, so no Subject line goes past 78 characters.
 */
function encodeSubject(value: string): string {
  const longWord = value.split(" ").some((word) => word.length > 78 - "Subject: ".length);

  return longWord ? encodedWords(value) : encodeHeaderText(value);
}

function encodedWords(value: string): string {
  const words: string[] = [];
  let chunk = "";

  for (const char of value) {
    // 42 bytes of UTF-8 is 56 base64 characters: 12 + 56 = 68 per word, so "Subject: " fits.
    if (toBytes(chunk + char).length > 42) {
      words.push(chunk);
      chunk = "";
    }

    chunk += char;
  }

  if (chunk) words.push(chunk);

  return words.map((word) => `=?UTF-8?B?${base64Encode(toBytes(word))}?=`).join(" ");
}

/** `Name: value`, folded at spaces to lines of at most 78 characters. */
function header(name: string, value: string): string {
  const words = value.split(" ");
  const lines: string[] = [];
  let line = `${name}:`;

  for (const word of words) {
    // Fold only before a word, so no continuation line is only white space.
    if (word && line.length + 1 + word.length > 78 && line.length > name.length + 1) {
      lines.push(line);
      line = ` ${word}`;
    } else {
      line += ` ${word}`;
    }
  }

  lines.push(line);

  if (lines.some((entry) => entry.length > HARD_LINE_LIMIT)) {
    fail(`The ${name} header has a line longer than ${HARD_LINE_LIMIT} characters.`);
  }

  return lines.join(CRLF);
}

/** `"Name" <email>`, with an RFC 2047 name when it is not ASCII. */
export function formatAddress(address: MailAddress): string {
  const email = address.email.trim();

  assertNoLineBreak("An address", email);

  if (hasControlCharacter(email) || !EMAIL.test(email)) fail(`"${email}" is not an email address.`);

  const name = address.name?.trim();

  if (!name) return email;

  assertNoLineBreak("A display name", name);

  if (!isPrintableAscii(name) || name.includes("=?")) return `${encodeHeaderText(name)} <${email}>`;

  if (ATOM_PHRASE.test(name)) return `${name} <${email}>`;

  return `"${name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}" <${email}>`;
}

function addressList(addresses: ReadonlyArray<MailAddress>): string {
  return addresses.map(formatAddress).join(", ");
}

/** `<id>` from an id with or without brackets. */
function bracketed(label: string, id: string): string {
  assertNoLineBreak(label, id);

  const bare = id.trim().replace(/^<|>$/g, "");

  // Printable US-ASCII without space or angle brackets (RFC 5322 §3.6.4 msg-id characters).
  if (!/^[!-;=?-~]+$/.test(bare)) fail(`${label} "${id}" is not a Message-ID.`);

  return `<${bare}>`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** RFC 5322 date-time in UTC, such as `Sat, 28 Nov 2026 09:05:00 +0000`. */
function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function formatDate(date: Date | number): string {
  const at = new Date(date);

  return `${DAYS[at.getUTCDay()]}, ${pad(at.getUTCDate())} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())} +0000`;
}

/** RFC 2231 `filename*=UTF-8''…` when the name is not plain ASCII; quoted otherwise. */
function fileParameter(key: string, filename: string): string {
  assertNoLineBreak("A file name", filename);

  const parameter =
    isPrintableAscii(filename) && !/["\\]/.test(filename)
      ? `${key}="${filename}"`
      : `${key}*=UTF-8''${encodeURIComponent(filename).replace(
          /['()*]/g,
          (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
        )}`;

  // Keeps the Content-Type and Content-Disposition lines within the 998-character limit.
  if (parameter.length > HARD_LINE_LIMIT - 100) fail("A file name is too long.");

  return parameter;
}

// --- Body encoding --------------------------------------------------------------------------

/** Quoted-printable (RFC 2045 §6.7) of UTF-8 text, with CRLF line ends. */
export function encodeQuotedPrintable(text: string): string {
  const out: string[] = [];

  for (const sourceLine of text.replaceAll(/\r\n?/g, "\n").split("\n")) {
    const bytes = toBytes(sourceLine);
    let line = "";

    bytes.forEach((byte, index) => {
      const last = index === bytes.length - 1;

      const literal =
        (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !last);

      const token = literal
        ? String.fromCharCode(byte)
        : `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;

      if (line.length + token.length > LINE_LIMIT - 1) {
        out.push(`${line}=`);
        line = "";
      }

      line += token;
    });

    out.push(line);
  }

  return out.join(CRLF);
}

function base64Lines(bytes: Uint8Array): string {
  return (base64Encode(bytes).match(/.{1,76}/g) ?? []).join(CRLF);
}

function textPart(subtype: "plain" | "html", content: string): string {
  return [
    `Content-Type: text/${subtype}; charset="UTF-8"`,
    "Content-Transfer-Encoding: quoted-printable",
    "",
    encodeQuotedPrintable(content),
  ].join(CRLF);
}

function multipart(subtype: string, boundary: string, parts: ReadonlyArray<string>): string {
  return [
    `Content-Type: multipart/${subtype}; boundary="${boundary}"`,
    "",
    ...parts.flatMap((part) => [`--${boundary}`, part]),
    `--${boundary}--`,
    "",
  ].join(CRLF);
}

function attachmentPart(attachment: MailAttachment): string {
  const contentType = attachment.contentType.trim().toLowerCase();

  assertNoLineBreak("A content type", contentType);

  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(contentType)) {
    fail(`"${attachment.contentType}" is not a content type.`);
  }

  return [
    `Content-Type: ${contentType}; ${fileParameter("name", attachment.filename)}`,
    `Content-Disposition: ${attachment.contentId ? "inline" : "attachment"}; ${fileParameter("filename", attachment.filename)}`,
    ...(attachment.contentId
      ? [`Content-ID: ${bracketed("A Content-ID", attachment.contentId)}`]
      : []),
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(attachment.content),
  ].join(CRLF);
}

const randomBoundary = () =>
  `=_comp_${Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("hex")}`;

/** Builds the message. Throws `MimeError`; `buildMime` is the Effect form. */
export function buildMimeSync(mail: OutgoingMail, options: BuildMimeOptions = {}): string {
  const boundary = options.boundary ?? randomBoundary;
  const now = options.now ?? Date.now;

  if (mail.to.length + (mail.cc?.length ?? 0) + (mail.bcc?.length ?? 0) === 0) {
    fail("The message has no recipients.");
  }

  if (mail.text === undefined && mail.html === undefined) fail("The message has no body.");

  assertNoLineBreak("The subject", mail.subject);

  const headers: string[] = [
    header("From", formatAddress(mail.from)),
    ...(mail.to.length ? [header("To", addressList(mail.to))] : []),
    ...(mail.cc?.length ? [header("Cc", addressList(mail.cc))] : []),
    ...(mail.bcc?.length ? [header("Bcc", addressList(mail.bcc))] : []),
    ...(mail.replyTo?.length ? [header("Reply-To", addressList(mail.replyTo))] : []),
    header("Subject", encodeSubject(mail.subject)),
    header("Date", formatDate(mail.date ?? now())),
    ...(mail.messageId ? [header("Message-ID", bracketed("The Message-ID", mail.messageId))] : []),
    ...(mail.inReplyTo ? [header("In-Reply-To", bracketed("In-Reply-To", mail.inReplyTo))] : []),
    ...(mail.references?.length
      ? [header("References", mail.references.map((id) => bracketed("A reference", id)).join(" "))]
      : []),
  ];

  for (const [name, value] of mail.headers ?? []) {
    if (!HEADER_NAME.test(name)) fail(`"${name}" is not a header name.`);

    if (STRUCTURAL_HEADERS.has(name.toLowerCase())) fail(`Set "${name}" through its own field.`);

    assertNoLineBreak(`The ${name} header`, value);
    headers.push(header(name, encodeHeaderText(value)));
  }

  headers.push("MIME-Version: 1.0");

  const bodyParts = [
    ...(mail.text === undefined ? [] : [textPart("plain", mail.text)]),
    ...(mail.html === undefined ? [] : [textPart("html", mail.html)]),
  ];

  const body =
    bodyParts.length === 1 ? (bodyParts[0] ?? "") : multipart("alternative", boundary(), bodyParts);

  const content = mail.attachments?.length
    ? multipart("mixed", boundary(), [body, ...mail.attachments.map(attachmentPart)])
    : body;

  return `${headers.join(CRLF)}${CRLF}${content}`;
}

/** Builds the RFC 5322 message to pass to `GmailClient.send` as `raw`. */
export const buildMime = (
  mail: OutgoingMail,
  options?: BuildMimeOptions,
): Effect.Effect<string, MimeError> =>
  Effect.try({
    try: () => buildMimeSync(mail, options),
    catch: (cause) =>
      cause instanceof MimeError ? cause : new MimeError({ message: String(cause) }),
  });

/** A new Message-ID, such as `<out_3f9…@mail.example.com>`. */
export function createMessageId(
  domain: string,
  random: () => string = () =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex"),
): string {
  return `<${random()}@${domain}>`;
}

export interface ReplyThreading {
  readonly inReplyTo?: string;
  readonly references: ReadonlyArray<string>;
}

/** The threading headers of a reply to `parent` (RFC 5322 §3.6.4). */
export function replyThreading(parent: {
  readonly messageId: string | null;
  readonly inReplyTo?: string | null;
  readonly references: ReadonlyArray<string>;
}): ReplyThreading {
  const ancestors = parent.references.length
    ? parent.references
    : parent.inReplyTo
      ? [parent.inReplyTo]
      : [];

  if (!parent.messageId) return { references: ancestors };

  return { inReplyTo: parent.messageId, references: [...ancestors, parent.messageId] };
}

/** `Re: subject`, unless it already starts with `Re:`. */
export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
}

// --- Header parsing -------------------------------------------------------------------------

/** The first header with this name, case-insensitive. */
export function headerValue(
  headers: ReadonlyArray<GmailHeader> | undefined,
  name: string,
): string | null {
  const lower = name.toLowerCase();

  return headers?.find((entry) => entry.name.toLowerCase() === lower)?.value ?? null;
}

function decodeQ(text: string): Uint8Array {
  const bytes: number[] = [];

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (char === "_") {
      bytes.push(32);
    } else if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(text.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(text.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(text.charCodeAt(index) & 0xff);
    }
  }

  return new Uint8Array(bytes);
}

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

/**
 * Decodes RFC 2047 encoded words. Space between two encoded words is dropped, and the bytes of
 * neighbouring words in one charset are joined first, so a split character still decodes.
 */
export function decodeEncodedWords(value: string): string {
  const pieces: Array<{ text: string } | { charset: string; bytes: Uint8Array }> = [];
  let last = 0;

  for (const match of value.matchAll(ENCODED_WORD)) {
    const between = value.slice(last, match.index);
    const previous = pieces.at(-1);

    if (between && !(previous && "bytes" in previous && /^\s+$/.test(between))) {
      pieces.push({ text: between });
    }

    const charset = (match[1] ?? "utf-8").split("*")[0]?.toLowerCase() ?? "utf-8";
    const data = match[3] ?? "";
    const bytes = match[2]?.toUpperCase() === "B" ? base64UrlDecode(data) : decodeQ(data);
    const tail = pieces.at(-1);

    if (tail && "bytes" in tail && tail.charset === charset) {
      const joined = new Uint8Array(tail.bytes.length + bytes.length);

      joined.set(tail.bytes);
      joined.set(bytes, tail.bytes.length);
      pieces[pieces.length - 1] = { charset, bytes: joined };
    } else {
      pieces.push({ charset, bytes });
    }

    last = (match.index ?? 0) + match[0].length;
  }

  if (last < value.length) pieces.push({ text: value.slice(last) });

  return pieces
    .map((piece) => ("text" in piece ? piece.text : decodeText(piece.bytes, piece.charset)))
    .join("");
}

/** Splits at top-level separators, outside quotes, comments and angle brackets. */
function splitTopLevel(value: string, separators: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let comment = 0;
  let angle = false;

  for (let index = 0; index < value.length; index++) {
    const char = value[index] ?? "";

    if (quoted) {
      current += char;

      if (char === "\\") {
        current += value[index + 1] ?? "";
        index++;
      } else if (char === '"') {
        quoted = false;
      }

      continue;
    }

    if (char === '"' && comment === 0) quoted = true;
    else if (char === "(") comment++;
    else if (char === ")" && comment > 0) comment--;
    else if (char === "<" && comment === 0) angle = true;
    else if (char === ">" && comment === 0) angle = false;
    else if (comment === 0 && !angle && separators.includes(char)) {
      parts.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  parts.push(current);

  return parts;
}

function stripComments(value: string) {
  const comments: string[] = [];
  let text = "";
  let depth = 0;
  let comment = "";
  let quoted = false;
  let escaped = false;

  for (const char of value) {
    if (depth === 0 && char === '"' && !escaped) quoted = !quoted;

    escaped = quoted && !escaped && char === "\\";

    if (!quoted && char === "(") {
      if (depth > 0) comment += char;
      depth++;
    } else if (!quoted && char === ")" && depth > 0) {
      depth--;

      if (depth === 0) {
        comments.push(comment);
        comment = "";
      } else {
        comment += char;
      }
    } else if (depth > 0) {
      comment += char;
    } else {
      text += char;
    }
  }

  return { text, comments };
}

function unquote(value: string): string {
  const trimmed = value.trim();

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, "$1");
  }

  return trimmed;
}

/** One mailbox, such as `"Ada L." <ada@x.com>`, `ada@x.com (Ada)` or `=?UTF-8?B?…?= <a@x>`. */
function parseMailbox(value: string): MailAddress | null {
  const angle = value.lastIndexOf("<");
  const close = value.lastIndexOf(">");

  if (angle >= 0 && close > angle) {
    const email = value.slice(angle + 1, close).trim();
    const display = stripComments(value.slice(0, angle)).text;
    const name = decodeEncodedWords(unquote(display.replace(/\s+/g, " ")));

    return email.includes("@") ? { name: name || null, email } : null;
  }

  const { text, comments } = stripComments(value);
  const email = text.trim();

  if (!email.includes("@") || /\s/.test(email)) return null;

  const name = comments.length ? decodeEncodedWords(comments.join(" ").trim()) : "";

  return { name: name || null, email };
}

/** An address header (From, To, Cc, Reply-To), groups included. Bad entries are skipped. */
export function parseAddressList(value: string | null | undefined): MailAddress[] {
  if (!value) return [];

  return splitTopLevel(value, ",;").flatMap((entry) => {
    // A group (`Team: a@x, b@x;`): drop the group name before the colon.
    const [first, ...rest] = splitTopLevel(entry, ":");
    const mailbox = rest.length ? rest.join(":") : (first ?? "");
    const parsed = mailbox.trim() ? parseMailbox(mailbox) : null;

    return parsed ? [parsed] : [];
  });
}

/** `<id@host>` as written in headers, or null. Case is kept: the left part is case-sensitive. */
export function normalizeMessageId(value: string | null | undefined): string | null {
  const bare = value?.trim().replace(/^<|>$/g, "").trim();

  return bare && !/[\s<>]/.test(bare) ? `<${bare}>` : null;
}

/** Every Message-ID in a References or In-Reply-To header, in order. */
export function parseMessageIds(value: string | null | undefined): string[] {
  if (!value) return [];

  const ids = [...value.matchAll(/<[^<>\s]+>/g)].map((match) => match[0]);

  if (ids.length) return ids;

  return value
    .split(/[\s,]+/)
    .flatMap((token) => (token.includes("@") ? [normalizeMessageId(token) ?? ""] : []))
    .filter(Boolean);
}

/** A Date header as epoch milliseconds, or null. */
export function parseDateHeader(value: string | null | undefined): number | null {
  if (!value) return null;

  const at = Date.parse(stripComments(value).text.trim());

  return Number.isNaN(at) ? null : at;
}

// --- Content-Type and parameters ------------------------------------------------------------

interface HeaderParams {
  readonly value: string;
  readonly params: ReadonlyMap<string, string>;
}

/** `type/subtype; a="b"; c*=UTF-8''%E2%82%AC` → value and decoded parameters. */
export function parseHeaderParams(raw: string | null | undefined): HeaderParams {
  const [first = "", ...rest] = splitTopLevel(raw ?? "", ";");
  const params = new Map<string, string>();
  const continued = new Map<string, Array<{ index: number; value: string; encoded: boolean }>>();

  for (const piece of rest) {
    const equals = piece.indexOf("=");

    if (equals < 0) continue;

    const key = piece.slice(0, equals).trim().toLowerCase();
    const value = unquote(piece.slice(equals + 1));
    const section = /^(.+?)\*(\d+)(\*?)$/.exec(key);

    if (section) {
      const list = continued.get(section[1] ?? "") ?? [];

      list.push({ index: Number(section[2]), value, encoded: section[3] === "*" });
      continued.set(section[1] ?? "", list);
    } else if (key.endsWith("*")) {
      params.set(key.slice(0, -1), decodeRfc2231(value));
    } else {
      params.set(key, decodeEncodedWords(value));
    }
  }

  for (const [key, list] of continued) {
    const ordered = list.toSorted((left, right) => left.index - right.index);
    const encoded = ordered[0]?.encoded ?? false;
    const joined = ordered.map((entry) => entry.value).join("");

    params.set(key, encoded ? decodeRfc2231(joined) : joined);
  }

  return { value: first.trim().toLowerCase(), params };
}

/** `charset'lang'%XX…` (RFC 2231). */
function decodeRfc2231(value: string): string {
  const match = /^([^']*)'[^']*'(.*)$/.exec(value);
  const charset = match?.[1] || "utf-8";
  const encoded = match ? (match[2] ?? "") : value;
  const bytes: number[] = [];

  for (let index = 0; index < encoded.length; index++) {
    if (encoded[index] === "%" && /^[0-9A-Fa-f]{2}$/.test(encoded.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(encoded.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(encoded.charCodeAt(index) & 0xff);
    }
  }

  return decodeText(new Uint8Array(bytes), charset);
}

// --- Gmail message parsing ------------------------------------------------------------------

export interface ParsedAttachment {
  readonly partId: string | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  /** Fetch the bytes with `GmailClient.getAttachment(messageId, attachmentId)`. */
  readonly attachmentId: string | null;
  readonly contentId: string | null;
  readonly inline: boolean;
}

export interface ParsedMail {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds: ReadonlyArray<string>;
  readonly snippet: string;
  readonly historyId: string | null;
  /** When Gmail received or sent it, epoch milliseconds. Prefer it to the Date header. */
  readonly internalDate: number | null;
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: ReadonlyArray<string>;
  readonly subject: string;
  readonly from: MailAddress | null;
  readonly to: ReadonlyArray<MailAddress>;
  readonly cc: ReadonlyArray<MailAddress>;
  readonly bcc: ReadonlyArray<MailAddress>;
  readonly replyTo: ReadonlyArray<MailAddress>;
  /** The Date header, epoch milliseconds. */
  readonly date: number | null;
  /** The top-level headers, as Gmail gave them. */
  readonly headers: ReadonlyArray<GmailHeader>;
  /** Null for a `metadata` message or a message without that body. */
  readonly text: string | null;
  readonly html: string | null;
  readonly attachments: ReadonlyArray<ParsedAttachment>;
}

function isAttachment(part: GmailMessagePart): boolean {
  const disposition = parseHeaderParams(headerValue(part.headers, "content-disposition")).value;

  return Boolean(part.filename) || disposition === "attachment";
}

function partText(part: GmailMessagePart): string | null {
  const data = part.body?.data;

  if (data === undefined) return null;

  const charset = parseHeaderParams(headerValue(part.headers, "content-type")).params.get(
    "charset",
  );

  return decodeText(base64UrlDecode(data), charset);
}

interface FoundBodies {
  text: string | null;
  html: string | null;
  readonly attachments: ParsedAttachment[];
}

function walk(part: GmailMessagePart, found: FoundBodies) {
  const mimeType = (part.mimeType ?? "").toLowerCase();

  if (part.parts?.length) {
    for (const child of part.parts) walk(child, found);

    return;
  }

  if (mimeType.startsWith("multipart/")) return;

  if (isAttachment(part) || (part.body?.attachmentId && !mimeType.startsWith("text/"))) {
    const disposition = parseHeaderParams(headerValue(part.headers, "content-disposition"));
    const contentId = normalizeMessageId(headerValue(part.headers, "content-id"));

    found.attachments.push({
      partId: part.partId ?? null,
      filename: part.filename || disposition.params.get("filename") || "",
      mimeType,
      size: part.body?.size ?? 0,
      attachmentId: part.body?.attachmentId ?? null,
      contentId: contentId ? contentId.slice(1, -1) : null,
      inline: disposition.value === "inline" || (!disposition.value && contentId !== null),
    });

    return;
  }

  if (mimeType === "text/plain" && found.text === null) found.text = partText(part);
  else if (mimeType === "text/html" && found.html === null) found.html = partText(part);
}

/** Reads a Gmail `full` or `metadata` message into addresses, threading, bodies and files. */
export function parseGmailMessage(message: GmailMessage): ParsedMail {
  const headers = message.payload?.headers ?? [];

  const found: FoundBodies = { text: null, html: null, attachments: [] };

  if (message.payload) walk(message.payload, found);

  const internal = Number(message.internalDate ?? Number.NaN);
  const inReplyTo = parseMessageIds(headerValue(headers, "in-reply-to"))[0] ?? null;

  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds ?? [],
    snippet: message.snippet ?? "",
    historyId: message.historyId ?? null,
    internalDate: Number.isFinite(internal) ? internal : null,
    messageId: normalizeMessageId(headerValue(headers, "message-id")),
    inReplyTo,
    references: parseMessageIds(headerValue(headers, "references")),
    subject: decodeEncodedWords(headerValue(headers, "subject") ?? "").trim(),
    from: parseAddressList(headerValue(headers, "from"))[0] ?? null,
    to: parseAddressList(headerValue(headers, "to")),
    cc: parseAddressList(headerValue(headers, "cc")),
    bcc: parseAddressList(headerValue(headers, "bcc")),
    replyTo: parseAddressList(headerValue(headers, "reply-to")),
    date: parseDateHeader(headerValue(headers, "date")),
    headers,
    text: found.text,
    html: found.html,
    attachments: found.attachments,
  };
}

// --- Raw RFC 5322 parsing -------------------------------------------------------------------

function decodeQuotedPrintable(binary: string): Uint8Array {
  const bytes: number[] = [];
  const text = binary.replace(/=\r?\n/g, "");

  for (let index = 0; index < text.length; index++) {
    if (text[index] === "=" && /^[0-9A-Fa-f]{2}$/.test(text.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(text.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(text.charCodeAt(index) & 0xff);
    }
  }

  return new Uint8Array(bytes);
}

/** Bytes as a string of one character per byte, so offsets stay byte offsets. */
function binaryString(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}

function binaryBytes(binary: string): Uint8Array {
  return new Uint8Array(Buffer.from(binary, "latin1"));
}

function splitHeaderBody(binary: string) {
  const match = /\r?\n\r?\n/.exec(binary);

  if (!match) return { head: binary, body: "" };

  return { head: binary.slice(0, match.index), body: binary.slice(match.index + match[0].length) };
}

function parseHeaderBlock(head: string): GmailHeader[] {
  return head
    .replace(/\r?\n(?=[ \t])/g, "")
    .split(/\r?\n/)
    .flatMap((line) => {
      const colon = line.indexOf(":");

      if (colon <= 0) return [];

      // Header bytes may be raw UTF-8 (RFC 6532).
      return [
        {
          name: line.slice(0, colon).trim(),
          value: decodeText(binaryBytes(line.slice(colon + 1).trim())),
        },
      ];
    });
}

function parsePart(binary: string, partId: string): GmailMessagePart {
  const { head, body } = splitHeaderBody(binary);
  const headers = parseHeaderBlock(head);
  const contentType = parseHeaderParams(headerValue(headers, "content-type") ?? "text/plain");
  const mimeType = contentType.value || "text/plain";
  const disposition = parseHeaderParams(headerValue(headers, "content-disposition"));
  const filename = disposition.params.get("filename") ?? contentType.params.get("name") ?? "";
  const boundary = contentType.params.get("boundary");

  if (mimeType.startsWith("multipart/") && boundary) {
    const delimiter = `--${boundary}`;
    const sections = body.split(new RegExp(`(?:^|\\r?\\n)${escapeRegExp(delimiter)}`));
    const parts: GmailMessagePart[] = [];

    // sections[0] is the preamble; a section starting with "--" is the close delimiter.
    for (const section of sections.slice(1)) {
      if (section.startsWith("--")) break;

      const content = section.replace(/^[ \t]*\r?\n/, "");
      const childId = partId === "" ? String(parts.length) : `${partId}.${parts.length}`;

      parts.push(parsePart(content, childId));
    }

    return { partId, mimeType, filename, headers, body: { size: 0 }, parts };
  }

  const encoding = (headerValue(headers, "content-transfer-encoding") ?? "").trim().toLowerCase();

  const bytes =
    encoding === "base64"
      ? new Uint8Array(Buffer.from(body.replace(/\s+/g, ""), "base64"))
      : encoding === "quoted-printable"
        ? decodeQuotedPrintable(body)
        : binaryBytes(body);

  return {
    partId,
    mimeType,
    filename,
    headers,
    body: { size: bytes.length, data: base64UrlEncode(bytes) },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Raw RFC 5322 bytes as Gmail's part tree, with the transfer encodings removed. */
export function parseRawMessage(raw: string | Uint8Array): GmailMessagePart {
  return parsePart(binaryString(toBytes(raw)), "");
}
