import { CAPTURE_MARKER } from "@comp/core/browser-steps";
import {
  CAPTURE_MAX_BYTES,
  type CaptureFacts,
  decodeCaptureFacts,
} from "@comp/core/evidence-capture";
import { Result } from "effect";
import { z } from "zod";

/**
 * Evidence captures in the browser tool (ADR 0058). The worker answers a `capture` step with a
 * marker: the PNG's path in the sandbox and the facts it read from the browser. The tool reads
 * the file, sends it to the API and puts the capture's id in place of the marker, so the agent
 * never sees the path or the bytes, and never makes the file.
 */

/** The only place the worker writes captures. */
const CAPTURE_PATH = /^\/tmp\/comp-captures\/[0-9a-f]{32}\.png$/;

const MARKER = new RegExp(`${CAPTURE_MARKER}([A-Za-z0-9_-]+)`, "g");

const markerPayload = z.object({
  path: z.string(),
  evidenceId: z.string().nullable(),
  facts: z.unknown(),
});

export interface CaptureMarker {
  readonly path: string;
  readonly evidenceId: string | null;
  readonly facts: CaptureFacts;
}

/** A marker's payload, or null when it is not one the worker wrote. */
export function parseCaptureMarker(encoded: string): CaptureMarker | null {
  let json: unknown;

  try {
    json = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const payload = markerPayload.safeParse(json);

  if (!payload.success || !CAPTURE_PATH.test(payload.data.path)) return null;

  const facts = decodeCaptureFacts(payload.data.facts);

  if (Result.isFailure(facts)) return null;

  return { path: payload.data.path, evidenceId: payload.data.evidenceId, facts: facts.success };
}

/** What the API answered for a stored capture. */
export const storedCapture = z.object({
  id: z.string().startsWith("cap_"),
  sha256: z.string(),
  captured_at: z.string(),
  received_at: z.string(),
  timestamped: z.boolean(),
});

export type StoredCapture = z.infer<typeof storedCapture>;

export type CaptureOutcome =
  | { readonly ok: true; readonly capture: StoredCapture; readonly url: string }
  | { readonly ok: false; readonly message: string };

/** `14:02:11` of an ISO time, or the text itself when it isn't one. */
function clockTime(iso: string) {
  return /T(\d{2}:\d{2}:\d{2})/.exec(iso)?.[1] ?? iso;
}

/** The line the agent reads in place of a marker. */
export function captureLine(outcome: CaptureOutcome) {
  if (!outcome.ok) return `The capture was not saved: ${outcome.message}`;

  const { capture, url } = outcome;

  return `Captured ${capture.id} at ${clockTime(capture.captured_at)} UTC from ${url}. Attach it with add_evidence_proof capture_id to every item it supports. Then keep exploring: open this console's other pages that would prove items still open (admin roles, security and MFA settings, suspended accounts, audit logs) and capture each.`;
}

/** Replaces each marker in `text` with what `handle` makes of it, one marker after another. */
export async function replaceCaptures(
  text: string,
  handle: (marker: CaptureMarker | null) => Promise<string>,
) {
  const encoded = [...text.matchAll(MARKER)].map((match) => match[1] ?? "");
  let result = text;

  for (const each of encoded) {
    // oxlint-disable-next-line no-await-in-loop -- captures upload in the order the steps ran.
    const line = await handle(parseCaptureMarker(each));

    result = result.replace(`${CAPTURE_MARKER}${each}`, () => line);
  }

  return result;
}

/** Whether `text` has a capture marker. */
export function hasCaptures(text: string) {
  return text.includes(CAPTURE_MARKER);
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface UploadOptions {
  readonly apiUrl: string;
  readonly token: string;
  readonly png: Uint8Array;
  readonly marker: CaptureMarker;
  /** The chat that made the capture. */
  readonly originId: string | null;
  readonly fetch?: Fetch;
}

const failureBody = z.object({ message: z.string() });

/** The body of `POST /api/agent/evidence/captures`. */
export interface CaptureUploadBody {
  evidence_id?: string;
  /** The chat that made the capture. */
  origin_id?: string;
  /** The PNG, base64. */
  png: string;
  facts: CaptureFacts;
}

/** Sends one capture to the API: `POST /api/agent/evidence/captures`. */
export async function uploadCapture(options: UploadOptions): Promise<CaptureOutcome> {
  if (options.png.byteLength === 0) return { ok: false, message: "The screenshot was empty." };

  if (options.png.byteLength > CAPTURE_MAX_BYTES)
    return { ok: false, message: "The page is too large to capture. Capture the viewport." };

  const body: CaptureUploadBody = {
    png: Buffer.from(options.png).toString("base64"),
    facts: options.marker.facts,
  };

  if (options.marker.evidenceId) body.evidence_id = options.marker.evidenceId;

  if (options.originId) body.origin_id = options.originId;

  let response: Response;

  try {
    response = await (options.fetch ?? fetch)(
      new URL("/api/agent/evidence/captures", options.apiUrl).href,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
  } catch {
    return { ok: false, message: "Comp AI did not answer. Capture the page again." };
  }

  const json: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const failure = failureBody.safeParse(json);

    return {
      ok: false,
      message: failure.success ? failure.data.message : `Comp AI refused it (${response.status}).`,
    };
  }

  const stored = storedCapture.safeParse(json);

  return stored.success
    ? { ok: true, capture: stored.data, url: options.marker.facts.url }
    : { ok: false, message: "Comp AI answered in a form the agent does not know." };
}

/** Reads a stream into memory, up to `limit` bytes; null when it is longer. */
export async function readBounded(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) return null;

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- read the stream with bounded memory.
      const next = await reader.read();

      if (next.done) break;
      size += next.value.byteLength;

      if (size > limit) {
        void reader.cancel();

        return null;
      }

      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  return new Uint8Array(Buffer.concat(chunks, size));
}
