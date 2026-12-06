import { describe, expect, test } from "bun:test";
import { PDFDocument } from "pdf-lib";
import { readTimestampResponse, timestampFacts, timestampRequest } from "./rfc3161.ts";
import { fakeTimestampResponse, refusedTimestampResponse } from "./rfc3161-fixtures.ts";
import { solidPng } from "./png-fixture.ts";
import { stampedPdf } from "./stamp-adapter.ts";
import { timestampClient } from "./timestamp-adapter.ts";

const digest = new Uint8Array(32).map((_, index) => index + 1);

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("RFC 3161", () => {
  test("a request is a DER TimeStampReq over the SHA-256 digest with certReq", () => {
    const request = timestampRequest(digest, Uint8Array.from([0x80, 1, 2]));

    expect(request[0]).toBe(0x30);
    // version 1
    expect(hex(request.subarray(2, 5))).toBe("020101");
    // id-sha256 then the 32-byte digest
    expect(hex(request)).toContain(
      `0609608648016503040201050004 20${hex(digest)}`.replace(" ", ""),
    );
    // a nonce whose top bit is set keeps a leading zero, then certReq TRUE
    expect(hex(request)).toEndWith("0204008001020101ff");
  });

  test("a digest that is not 32 bytes is refused", () => {
    expect(() => timestampRequest(new Uint8Array(20), new Uint8Array(8))).toThrow();
  });

  test("reads the digest and time a granted answer covers", () => {
    const answer = readTimestampResponse(fakeTimestampResponse(digest));

    expect(answer.ok).toBe(true);

    const facts = answer.ok ? timestampFacts(answer.response) : null;

    expect(facts && hex(facts.digest)).toBe(hex(digest));
    expect(facts?.genTime?.toISOString()).toBe("2026-12-04T12:00:00.000Z");
  });

  test("a refusal and garbage are not tokens", () => {
    expect(readTimestampResponse(refusedTimestampResponse())).toEqual({
      ok: false,
      reason: "The authority refused (status 2).",
    });
    expect(readTimestampResponse(Uint8Array.from([1, 2, 3])).ok).toBe(false);
    expect(timestampFacts(Uint8Array.from([0x30, 0x00]))).toBeNull();
  });

  test("the client posts a timestamp query and keeps only a token over its digest", async () => {
    const seen: { url: string; type: string | null }[] = [];

    const client = timestampClient("https://tsa.test/tsr", {
      fetch: async (url, init) => {
        seen.push({ url, type: new Headers(init.headers).get("content-type") });

        return new Response(fakeTimestampResponse(digest), {
          headers: { "content-type": "application/timestamp-reply" },
        });
      },
    });

    expect((await client.stamp(digest)).ok).toBe(true);
    expect(seen).toEqual([{ url: "https://tsa.test/tsr", type: "application/timestamp-query" }]);

    const other = new Uint8Array(32).fill(9);

    expect(await client.stamp(other)).toEqual({
      ok: false,
      reason: "The token does not cover the manifest.",
    });
  });

  test("a failing authority gives a reason, not a throw", async () => {
    const down = timestampClient("https://tsa.test/tsr", {
      fetch: async () => new Response("no", { status: 503 }),
    });

    expect(await down.stamp(digest)).toEqual({ ok: false, reason: "The authority answered 503." });
  });
});

describe("the stamped PDF", () => {
  test("a tall capture continues across pages at the page's width", async () => {
    const pdf = await stampedPdf({
      png: solidPng(400, 4000),
      captureId: "cap_test",
      lines: [
        "Captured 2026-12-04 12:00:00Z (UTC)",
        `URL: https://admin.google.com/${"x".repeat(300)}`,
      ],
      createdAt: new Date("2026-12-04T12:00:01Z"),
      title: "Users – Admin Console ✓",
    });

    const document = await PDFDocument.load(pdf);

    expect(document.getPageCount()).toBeGreaterThan(3);
    expect(document.getTitle()).toBe("Evidence capture cap_test");
    expect(document.getCreationDate()?.toISOString()).toBe("2026-12-04T12:00:01.000Z");
  });

  test("a short capture is one page", async () => {
    const pdf = await stampedPdf({
      png: solidPng(1280, 800),
      captureId: "cap_short",
      lines: ["one line"],
      createdAt: new Date("2026-12-04T12:00:01Z"),
      title: "Short",
    });

    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });
});
