/**
 * RFC 3161 timestamps for evidence captures (ADR 0058): a request over a SHA-256 digest, the
 * authority's answer, and the two facts Comp AI reads back from a stored answer, the digest it
 * covers and the time it gives. Checking the authority's signature is the auditor's step
 * (`openssl ts -verify`); this module only reads DER.
 */

/** DER of AlgorithmIdentifier { id-sha256, NULL }. */
export const SHA256_ALGORITHM = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00,
]);

/** The OID of id-sha256, 2.16.840.1.101.3.4.2.1, as its DER contents. */
const SHA256_OID = Uint8Array.from([0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);

function length(size: number): number[] {
  if (size < 0x80) return [size];

  const bytes: number[] = [];

  for (let rest = size; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);

  return [0x80 | bytes.length, ...bytes];
}

/** One DER element: tag, length and the parts as its contents. */
export function element(tag: number, ...parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const head = [tag, ...length(size)];
  const out = new Uint8Array(head.length + size);

  out.set(head, 0);
  let offset = head.length;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }

  return out;
}

/** A positive DER INTEGER from big-endian bytes. */
function positiveInteger(bytes: Uint8Array): Uint8Array {
  let start = 0;

  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;

  const trimmed = bytes.subarray(start);

  return (trimmed[0] ?? 0) & 0x80
    ? element(0x02, Uint8Array.of(0), trimmed)
    : element(0x02, trimmed);
}

/**
 * A DER `TimeStampReq`: version 1, a SHA-256 message imprint of `digest`, a nonce, and
 * `certReq` true so the answer carries the authority's certificate.
 */
export function timestampRequest(digest: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (digest.byteLength !== 32) throw new Error("A SHA-256 digest is 32 bytes.");

  return element(
    0x30,
    element(0x02, Uint8Array.of(1)),
    element(0x30, SHA256_ALGORITHM, element(0x04, digest)),
    positiveInteger(nonce),
    element(0x01, Uint8Array.of(0xff)),
  );
}

interface Node {
  readonly tag: number;
  /** The contents, without tag and length. */
  readonly body: Uint8Array;
  /** The whole element, with tag and length. */
  readonly whole: Uint8Array;
}

/** The DER elements one after another in `bytes`. Throws on a malformed length. */
function children(bytes: Uint8Array): Node[] {
  const nodes: Node[] = [];
  let at = 0;

  while (at < bytes.length) {
    const start = at;
    const tag = bytes[at] ?? 0;

    // High-tag-number form never appears in the structures read here.
    if ((tag & 0x1f) === 0x1f) throw new Error("Unsupported DER tag.");

    at += 1;
    let size = bytes[at] ?? 0;
    at += 1;

    if (size & 0x80) {
      const count = size & 0x7f;

      if (count === 0 || count > 4) throw new Error("Unsupported DER length.");

      size = 0;

      for (let index = 0; index < count; index += 1) {
        size = size * 256 + (bytes[at] ?? 0);
        at += 1;
      }
    }

    if (at + size > bytes.length) throw new Error("Truncated DER.");

    nodes.push({
      tag,
      body: bytes.subarray(at, at + size),
      whole: bytes.subarray(start, at + size),
    });
    at += size;
  }

  return nodes;
}

const only = (bytes: Uint8Array) => {
  const [node] = children(bytes);

  if (!node) throw new Error("Empty DER.");

  return node;
};

const equalBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);

const integerOf = (node: Node) => node.body.reduce((value, byte) => value * 256 + byte, 0);

/** PKIStatus values that come with a token. */
const GRANTED = new Set([0, 1]);

export type TimestampAnswer =
  | { readonly ok: true; readonly response: Uint8Array }
  | { readonly ok: false; readonly reason: string };

/** Reads a `TimeStampResp`: granted (with or without changes) and carrying a token. */
export function readTimestampResponse(bytes: Uint8Array): TimestampAnswer {
  try {
    const response = only(bytes);

    if (response.tag !== 0x30) return { ok: false, reason: "The answer is not a TimeStampResp." };

    const [status, token] = children(response.body);
    const code = status ? children(status.body)[0] : undefined;

    if (!code || code.tag !== 0x02) return { ok: false, reason: "The answer has no status." };

    const value = integerOf(code);

    if (!GRANTED.has(value))
      return { ok: false, reason: `The authority refused (status ${value}).` };

    if (!token) return { ok: false, reason: "The answer has no token." };

    return { ok: true, response: Uint8Array.from(response.whole) };
  } catch {
    return { ok: false, reason: "The answer is not valid DER." };
  }
}

/** What a stored answer says: the SHA-256 digest it timestamps and when. */
export interface TimestampFacts {
  readonly digest: Uint8Array;
  readonly genTime: Date | null;
}

/**
 * The `TSTInfo` of a stored answer: TimeStampResp → token (ContentInfo) → SignedData →
 * encapContentInfo → eContent. Also takes a bare token. Null when it isn't one or is not SHA-256.
 */
export function timestampFacts(bytes: Uint8Array): TimestampFacts | null {
  try {
    let outer = only(bytes);
    let parts = children(outer.body);

    // A TimeStampResp starts with PKIStatusInfo (a SEQUENCE); a ContentInfo with its OID.
    if (parts[0]?.tag === 0x30 && parts[1]?.tag === 0x30) {
      outer = parts[1];
      parts = children(outer.body);
    }

    const signedWrapper = parts[1];

    if (parts[0]?.tag !== 0x06 || signedWrapper?.tag !== 0xa0) return null;

    const signedData = only(signedWrapper.body);
    const encap = children(signedData.body).find((node, index) => index > 0 && node.tag === 0x30);

    if (!encap) return null;

    const eContentWrapper = children(encap.body).find((node) => node.tag === 0xa0);

    if (!eContentWrapper) return null;

    const octets = only(eContentWrapper.body);

    if (octets.tag !== 0x04) return null;

    const tstInfo = only(octets.body);
    const fields = children(tstInfo.body);
    const imprint = fields[2];

    if (!imprint || imprint.tag !== 0x30) return null;

    const [algorithm, hashed] = children(imprint.body);
    const oid = algorithm ? children(algorithm.body)[0] : undefined;

    if (!oid || !equalBytes(oid.body, SHA256_OID) || hashed?.tag !== 0x04) return null;

    const time = fields.find((node) => node.tag === 0x18);

    return {
      digest: Uint8Array.from(hashed.body),
      genTime: time ? generalizedTime(time.body) : null,
    };
  } catch {
    return null;
  }
}

/** `YYYYMMDDHHMMSS[.fff]Z`. */
function generalizedTime(body: Uint8Array): Date | null {
  const text = new TextDecoder().decode(body);
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(text);

  if (!match) return null;

  const [, year, month, day, hour, minute, second, fraction] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}${fraction ? fraction.slice(0, 4) : ""}Z`;
  const date = new Date(iso);

  return Number.isNaN(date.getTime()) ? null : date;
}

export interface TimestampClient {
  readonly url: string;
  /** A token over `digest`, or a reason it could not get one. */
  readonly stamp: (digest: Uint8Array) => Promise<TimestampAnswer>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Asks the authority at `url` over HTTP (RFC 3161 section 3.4). */
export function timestampClient(
  url: string,
  options: { readonly fetch?: Fetch; readonly timeoutMs?: number } = {},
): TimestampClient {
  const fetchImpl = options.fetch ?? fetch;

  return {
    url,
    stamp: async (digest) => {
      const nonce = crypto.getRandomValues(new Uint8Array(8));

      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/timestamp-query",
            accept: "application/timestamp-reply",
          },
          body: timestampRequest(digest, nonce),
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        });

        if (!response.ok)
          return { ok: false, reason: `The authority answered ${response.status}.` };

        const answer = readTimestampResponse(new Uint8Array(await response.arrayBuffer()));

        if (!answer.ok) return answer;

        const facts = timestampFacts(answer.response);

        return facts && equalBytes(facts.digest, digest)
          ? answer
          : { ok: false, reason: "The token does not cover the manifest." };
      } catch (cause) {
        return {
          ok: false,
          reason: cause instanceof Error ? cause.message : "The authority did not answer.",
        };
      }
    },
  };
}
