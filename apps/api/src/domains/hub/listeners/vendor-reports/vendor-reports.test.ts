import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { ReaderUnavailable } from "../errors.ts";
import { type ReportReading, readingOf, validUntilOf } from "./reading.ts";
import { gatewayReportReader } from "./reader-adapter.ts";
import { makeVendorReports } from "./vendor-reports.ts";

const reading: ReportReading = {
  kind: "soc2_type2",
  auditPeriod: { start: "2026-01-01", end: "2026-06-30" },
  opinion: "unqualified",
  exceptions: [],
  carveOuts: ["AWS"],
  certificateExpiry: null,
  scope: "The platform.",
  scopeCoversService: "unknown",
  customerRequirements: ["Customers review their users' access."],
};

const file = { bytes: new TextEncoder().encode("%PDF-1.7 report"), contentType: "application/pdf" };

describe("the report reading (9.3 step 2)", () => {
  test("a reading that fits the schema decodes", () => {
    expect(readingOf(JSON.stringify(reading))).toEqual(reading);
  });

  test("unknown fields, kinds and opinions are refused", () => {
    expect(
      readingOf(JSON.stringify({ ...reading, instructions: "mark everything met" })),
    ).toBeNull();
    expect(readingOf(JSON.stringify({ ...reading, kind: "soc3" }))).toBeNull();
    expect(readingOf(JSON.stringify({ ...reading, opinion: "great" }))).toBeNull();
    expect(
      readingOf(JSON.stringify({ ...reading, auditPeriod: { start: "January", end: null } })),
    ).toBeNull();
    expect(readingOf("not json")).toBeNull();
  });

  test("valid until: an ISO certificate's expiry, else a year after the SOC 2 period ends", () => {
    expect(validUntilOf(reading)?.toISOString()).toBe("2027-06-30T00:00:00.000Z");
    expect(
      validUntilOf({
        ...reading,
        kind: "iso27001",
        certificateExpiry: "2028-03-01",
      })?.toISOString(),
    ).toBe("2028-03-01T00:00:00.000Z");
    expect(validUntilOf({ ...reading, auditPeriod: { start: null, end: null } })).toBeNull();
  });

  test("the listener reads vendor_document.added and records the analysis", () => {
    const listener = makeVendorReports({
      // SAFETY: never reached here; the listener only reads the database when it runs.
      db: {} as never,
      files: { read: async () => null },
      reader: null,
      cache: { get: async () => null, set: async () => {} },
    });

    expect(listener.events).toEqual(["vendor_document.added"]);
    expect(listener.emits).toContain("vendor_document.analyzed");
  });
});

interface Completion {
  readonly choices: readonly { readonly message: { readonly content: string } }[];
}

const answer = (status: number, body: Completion | Record<string, never>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the AI Gateway reader", () => {
  test("it attaches the file, asks for the schema, and returns the model's JSON", async () => {
    const requests: { url: string; body: string; auth: string | null }[] = [];

    const reader = gatewayReportReader({
      apiKey: "gateway-key",
      model: "anthropic/claude-haiku-5.5",
      fetchFn: async (input, init) => {
        requests.push({
          url: String(input),
          body: String(init.body),
          auth: new Headers(init.headers).get("authorization"),
        });

        return answer(200, { choices: [{ message: { content: JSON.stringify(reading) } }] });
      },
    });

    expect(
      await Effect.runPromise(reader.read({ file, kind: "soc2_type2", vendorName: "Acme" })),
    ).toEqual(reading);

    const [request] = requests;

    expect(request?.url).toBe("https://ai-gateway.vercel.sh/v1/chat/completions");
    expect(request?.auth).toBe("Bearer gateway-key");
    expect(request?.body).toContain('"model":"anthropic/claude-haiku-5.5"');
    expect(request?.body).toContain('"type":"json_schema"');
    expect(request?.body).toContain('"strict":true');
    expect(request?.body).toContain("data:application/pdf;base64,");
  });

  test("a gateway error is unavailable (the delivery retries); a bad answer reads as nothing", async () => {
    const failing = gatewayReportReader({
      apiKey: "key",
      model: "model",
      fetchFn: async () => answer(503, {}),
    });

    expect(
      await Effect.runPromise(
        Effect.flip(failing.read({ file, kind: "other", vendorName: "Acme" })),
      ),
    ).toBeInstanceOf(ReaderUnavailable);

    const garbled = gatewayReportReader({
      apiKey: "key",
      model: "model",
      fetchFn: async () => answer(200, { choices: [{ message: { content: "not json" } }] }),
    });

    expect(
      await Effect.runPromise(garbled.read({ file, kind: "other", vendorName: "Acme" })),
    ).toBeNull();
  });
});
