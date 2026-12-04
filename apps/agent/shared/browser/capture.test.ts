import { describe, expect, test } from "bun:test";
import { CAPTURE_MARKER } from "@comp/core/browser-steps";
import {
  captureLine,
  hasCaptures,
  parseCaptureMarker,
  readBounded,
  replaceCaptures,
  uploadCapture,
  type CaptureMarker,
} from "./capture.ts";

const facts = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-03T14:02:11.123Z",
  fullPage: true,
  viewport: { width: 1280, height: 800, deviceScale: 2 },
  userAgent: "Mozilla/5.0",
  textSha256: "a".repeat(64),
};

const path = `/tmp/comp-captures/${"0".repeat(32)}.png`;

/** What the worker puts in a marker; `facts` may be wrong on purpose. */
type WorkerPayload = {
  readonly path: string;
  readonly evidenceId: string | null;
  readonly facts: Omit<typeof facts, "fullPage"> & { readonly fullPage: boolean | string };
};

const encode = (payload: WorkerPayload) =>
  Buffer.from(JSON.stringify(payload)).toString("base64url");

const marker = (payload: WorkerPayload = { path, evidenceId: "evd_1", facts }) =>
  `${CAPTURE_MARKER}${encode(payload)}`;

describe("parseCaptureMarker", () => {
  test("reads what the worker wrote", () => {
    expect(parseCaptureMarker(encode({ path, evidenceId: null, facts }))).toEqual({
      path,
      evidenceId: null,
      facts,
    });
  });

  test("refuses a path outside the capture folder", () => {
    expect(parseCaptureMarker(encode({ path: "/etc/passwd", evidenceId: null, facts }))).toBe(null);
    expect(
      parseCaptureMarker(
        encode({ path: "/tmp/comp-captures/x; rm -rf /.png", evidenceId: null, facts }),
      ),
    ).toBe(null);
  });

  test("refuses facts that don't decode and text that isn't base64 JSON", () => {
    expect(
      parseCaptureMarker(encode({ path, evidenceId: null, facts: { ...facts, fullPage: "yes" } })),
    ).toBe(null);
    expect(parseCaptureMarker("not-json")).toBe(null);
  });
});

describe("replaceCaptures", () => {
  test("puts each capture's line where its marker was, in order", async () => {
    const answer = `1. capture: ${marker()}\n2. click: Done\n3. capture: ${marker({ path, evidenceId: null, facts })}`;
    const seen: (string | null)[] = [];

    const result = await replaceCaptures(answer, async (each) => {
      seen.push(each?.evidenceId ?? null);

      return `line ${seen.length}`;
    });

    expect(result).toBe("1. capture: line 1\n2. click: Done\n3. capture: line 2");
    expect(seen).toEqual(["evd_1", null]);
    expect(hasCaptures(result)).toBe(false);
    expect(hasCaptures(answer)).toBe(true);
  });

  test("passes null for a marker it can't read", async () => {
    const result = await replaceCaptures(`${CAPTURE_MARKER}abc`, async (each) =>
      each === null ? "bad" : "good",
    );

    expect(result).toBe("bad");
  });
});

describe("captureLine", () => {
  test("names the capture, its time and its page, never the file", () => {
    const line = captureLine({
      ok: true,
      url: facts.url,
      capture: {
        id: "cap_abc",
        sha256: "b".repeat(64),
        captured_at: facts.capturedAt,
        received_at: facts.capturedAt,
        timestamped: true,
      },
    });

    expect(line).toBe(
      "Captured cap_abc at 14:02:11 UTC from https://admin.google.com/ac/users. Attach it with add_evidence_proof capture_id to every item it supports. Then keep exploring: open this console's other pages that would prove items still open (admin roles, security and MFA settings, suspended accounts, audit logs) and capture each.",
    );
    expect(line).not.toContain(path);
  });

  test("says why a capture was not saved", () => {
    expect(captureLine({ ok: false, message: "No such evidence item." })).toBe(
      "The capture was not saved: No such evidence item.",
    );
  });
});

describe("uploadCapture", () => {
  const parsed: CaptureMarker = { path, evidenceId: "evd_1", facts };

  test("sends the PNG and the facts with the token, and reads the stored capture", async () => {
    const calls: { url: string; init: RequestInit }[] = [];

    const outcome = await uploadCapture({
      apiUrl: "https://api.example.com",
      token: "comp1.token",
      png: new Uint8Array([137, 80, 78, 71]),
      marker: parsed,
      originId: "session-1",
      fetch: async (url, init) => {
        calls.push({ url, init });

        return Response.json({
          id: "cap_1",
          sha256: "c".repeat(64),
          captured_at: facts.capturedAt,
          received_at: facts.capturedAt,
          timestamped: false,
        });
      },
    });

    expect(outcome.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://api.example.com/api/agent/evidence/captures");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer comp1.token");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      evidence_id: "evd_1",
      origin_id: "session-1",
      png: Buffer.from([137, 80, 78, 71]).toString("base64"),
      facts,
    });
  });

  test("shows the API's reason when it refuses", async () => {
    const outcome = await uploadCapture({
      apiUrl: "https://api.example.com",
      token: "t",
      png: new Uint8Array([1]),
      marker: parsed,
      originId: null,
      fetch: async () => Response.json({ message: "No such evidence item." }, { status: 404 }),
    });

    expect(outcome).toEqual({ ok: false, message: "No such evidence item." });
  });

  test("an empty file or an unreachable API is a failure, not a throw", async () => {
    expect(
      (
        await uploadCapture({
          apiUrl: "https://api.example.com",
          token: "t",
          png: new Uint8Array(),
          marker: parsed,
          originId: null,
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await uploadCapture({
          apiUrl: "https://api.example.com",
          token: "t",
          png: new Uint8Array([1]),
          marker: parsed,
          originId: null,
          fetch: async () => {
            throw new Error("down");
          },
        })
      ).ok,
    ).toBe(false);
  });
});

const stream = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4));
      controller.enqueue(new Uint8Array(4));
      controller.close();
    },
  });

test("readBounded stops at the limit", async () => {
  expect((await readBounded(stream(), 8))?.byteLength).toBe(8);
  expect(await readBounded(stream(), 7)).toBe(null);
  expect(await readBounded(null, 7)).toBe(null);
});
