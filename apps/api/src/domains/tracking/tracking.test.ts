import { describe, expect, test } from "bun:test";
import { parseCollect, parseIdentify } from "@comp/core/tracking";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { TrackingStore } from "./tracking-store.ts";
import { memoryTrackingStore } from "./tracking-store-memory.ts";
import { badRequest, Tracking, TRACKING_RATE_LIMIT } from "./tracking.ts";

const WS = "ws_a";
const COMPANY = "com_0123456789ABCDEFGHIJKLMN";
const OTHER_COMPANY = "com_ZYXWVUTSRQPONMLKJIHGFEDC";
const CONTACT = "ctc_0123456789ABCDEFGHIJKLMN";
const VISITOR = "visitor-0001";
const member = { userId: "user_1", activeWorkspaceId: WS };

/** One runtime per test: the service over a seeded memory store, on a test clock. */
function setup() {
  const memory = memoryTrackingStore({
    members: [`${WS}:user_1`],
    contacts: [{ id: CONTACT, workspaceId: WS, email: "ana@northwind.io", companyId: COMPANY }],
    companies: [
      { id: COMPANY, workspaceId: WS, domain: "northwind.io" },
      { id: OTHER_COMPANY, workspaceId: WS, domain: "acme.com" },
    ],
  });

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Tracking.layer.pipe(Layer.provide(Layer.succeed(TrackingStore, memory.store))),
      TestClock.layer(),
    ),
  );

  const run = <A, E>(effect: Effect.Effect<A, E, Tracking>) => runtime.runPromise(effect);

  const exit = <A, E>(effect: Effect.Effect<A, E, Tracking>) => runtime.runPromiseExit(effect);

  return {
    memory,
    run,
    exit,
    advance: (ms: number) => runtime.runPromise(TestClock.adjust(ms)),
  };
}

/** A body as the browser would send it. */
type Body = Readonly<Record<string, string | null>>;

/**
 * Sends a body the way the route does: parsed from its JSON text, or refused as a bad request.
 * Each call is 100 ms after the last, so visits keep their order inside one rate window.
 */
const send = {
  collect: (body: Body, ip: string) =>
    Effect.gen(function* () {
      yield* TestClock.adjust(100);

      const payload = parseCollect(JSON.stringify(body));

      return payload ? yield* (yield* Tracking).collect(payload, ip) : badRequest;
    }),
  identify: (body: Body, ip: string) =>
    Effect.gen(function* () {
      yield* TestClock.adjust(100);

      const payload = parseIdentify(JSON.stringify(body));

      return payload ? yield* (yield* Tracking).identify(payload, ip) : badRequest;
    }),
};

/** The service's calls as the signed-in member makes them. */
const tracking = {
  settings: () =>
    Effect.gen(function* () {
      return yield* (yield* Tracking).settings(member);
    }),
  enable: (actor = member) =>
    Effect.gen(function* () {
      return yield* (yield* Tracking).enable(actor);
    }),
  disable: () =>
    Effect.gen(function* () {
      return yield* (yield* Tracking).disable(member);
    }),
  activity: (kind: "company" | "contact", id: string) =>
    Effect.gen(function* () {
      return yield* (yield* Tracking).activity(member, kind, id);
    }),
};

async function enabled() {
  const context = setup();
  const { key } = await context.run(tracking.enable());

  if (!key) throw new Error("expected a key");

  return { ...context, key };
}

describe("tracking settings", () => {
  test("enable makes one key and keeps it; disable clears it", async () => {
    const { run } = setup();

    expect(await run(tracking.settings())).toEqual({ key: null });

    const first = await run(tracking.enable());

    expect(first.key).toMatch(/^trk_/);
    const second = await run(tracking.enable());
    expect(second.key).toBe(first.key);
    expect(second.txid).toBeGreaterThan(first.txid);

    await run(tracking.disable());

    expect(await run(tracking.settings())).toEqual({ key: null });
  });

  test("a non-member can't read or change the settings", async () => {
    const { exit } = setup();

    const result = await exit(tracking.enable({ userId: "stranger", activeWorkspaceId: WS }));

    expect(Exit.isFailure(result)).toBe(true);
  });
});

describe("collect", () => {
  test("refuses a bad body and an unknown key", async () => {
    const { run } = await enabled();

    expect(await run(send.collect({ nope: "yes" }, "1.1.1.1"))).toMatchObject({
      status: 400,
    });
    expect(
      await run(
        send.collect(
          { key: "trk_ZZZZZZZZZZZZZZZZZZZZZZZZ", visitor_id: VISITOR, path: "/" },
          "1.1.1.1",
        ),
      ),
    ).toMatchObject({ status: 404 });
  });

  test("stores a page view, unmatched until identified", async () => {
    const { run, memory, key } = await enabled();

    expect(
      await run(send.collect({ key, visitor_id: VISITOR, path: "/pricing?x=1" }, "1.1.1.1")),
    ).toEqual({ status: 204 });

    expect(memory.visits()).toHaveLength(1);
    expect(memory.visits()[0]).toMatchObject({
      workspaceId: WS,
      visitorId: VISITOR,
      path: "/pricing",
      contactId: null,
      companyId: null,
    });
  });

  test("a company domain from the site matches the company", async () => {
    const { run, memory, key } = await enabled();

    await run(
      send.collect(
        { key, visitor_id: VISITOR, path: "/", company_domain: "www.acme.com" },
        "1.1.1.1",
      ),
    );

    expect(memory.visits()[0]?.companyId).toBe(OTHER_COMPANY);
  });

  test("stops counting past the per-minute limit for a key and address", async () => {
    const { run, key, advance } = await enabled();
    const body = { key, visitor_id: VISITOR, path: "/" };

    for (let index = 0; index < TRACKING_RATE_LIMIT; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the limit counts calls in order.
      await run(send.collect(body, "2.2.2.2"));
    }

    expect(await run(send.collect(body, "2.2.2.2"))).toMatchObject({ status: 429 });
    // Another address has its own budget.
    expect(await run(send.collect(body, "3.3.3.3"))).toEqual({ status: 204 });

    await advance(120_000);

    expect(await run(send.collect(body, "2.2.2.2"))).toEqual({ status: 204 });
  });
});

describe("identify", () => {
  test("links earlier and later visits to the contact and their company", async () => {
    const { run, memory, key } = await enabled();

    await run(send.collect({ key, visitor_id: VISITOR, path: "/" }, "1.1.1.1"));
    expect(
      await run(
        send.identify({ key, visitor_id: VISITOR, email: " Ana@Northwind.io " }, "1.1.1.1"),
      ),
    ).toEqual({ status: 204 });
    await run(send.collect({ key, visitor_id: VISITOR, path: "/docs" }, "1.1.1.1"));

    expect(memory.visits().map((visit) => [visit.contactId, visit.companyId])).toEqual([
      [CONTACT, COMPANY],
      [CONTACT, COMPANY],
    ]);
  });

  test("an unknown email still matches the company of its domain", async () => {
    const { run, memory, key } = await enabled();

    await run(send.collect({ key, visitor_id: VISITOR, path: "/" }, "1.1.1.1"));
    await run(send.identify({ key, visitor_id: VISITOR, email: "bo@acme.com" }, "1.1.1.1"));

    expect(memory.visits()[0]).toMatchObject({ contactId: null, companyId: OTHER_COMPANY });
  });

  test("answers 204 whether or not the email is known, and leaves strangers alone", async () => {
    const { run, memory, key } = await enabled();

    await run(send.collect({ key, visitor_id: VISITOR, path: "/" }, "1.1.1.1"));

    expect(
      await run(send.identify({ key, visitor_id: VISITOR, email: "x@gmail.com" }, "1.1.1.1")),
    ).toEqual({ status: 204 });
    expect(memory.visits()[0]).toMatchObject({ contactId: null, companyId: null });
    expect(
      await run(send.identify({ key, visitor_id: VISITOR, email: "nope" }, "1.1.1.1")),
    ).toMatchObject({ status: 400 });
  });
});

describe("activity", () => {
  test("rolls up a contact's and a company's visits; null without visits", async () => {
    const { run, key } = await enabled();

    expect(await run(tracking.activity("company", COMPANY))).toBeNull();

    await run(
      send.collect(
        { key, visitor_id: VISITOR, path: "/", referrer: "https://www.google.com/" },
        "1.1.1.1",
      ),
    );
    await run(send.identify({ key, visitor_id: VISITOR, email: "ana@northwind.io" }, "1.1.1.1"));
    await run(send.collect({ key, visitor_id: VISITOR, path: "/pricing" }, "1.1.1.1"));
    await run(send.collect({ key, visitor_id: VISITOR, path: "/pricing" }, "1.1.1.1"));

    const company = await run(tracking.activity("company", COMPANY));

    expect(company).toMatchObject({
      views: 3,
      top_page: { path: "/pricing", views: 2 },
      original_source: "Google · organic",
      latest_source: "Direct",
    });
    expect(await run(tracking.activity("contact", CONTACT))).toEqual(company);
  });

  test("an id outside the workspace is not found", async () => {
    const { exit } = setup();

    const result = await exit(tracking.activity("company", "com_AAAAAAAAAAAAAAAAAAAAAAAA"));

    expect(Exit.isFailure(result)).toBe(true);
  });
});
