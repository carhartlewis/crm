import { describe, expect, test } from "bun:test";
import { createId } from "@comp/core/ids";
import { Effect, ManagedRuntime } from "effect";
import { clockAt } from "../../platform/test-clock.ts";
import type { Actor } from "../records/record-writes.ts";
import { recordLayers, recordServices } from "../records/records-testing.ts";

const alice: Actor = { userId: "user_alice", activeWorkspaceId: "ws_a" };
const outsider: Actor = { userId: "user_bob", activeWorkspaceId: "ws_a" };

function setup() {
  const woken: string[] = [];

  const wake = (kind: string) => () =>
    Effect.sync(() => {
      woken.push(kind);
    });

  const { memory, layer } = recordLayers({
    members: ["ws_a:user_alice"],
    companyEvents: { created: wake("company") },
    recordEvents: {
      contactCreated: wake("contact"),
      dealCreated: wake("deal"),
      dealStageChanged: wake("stage"),
    },
  });

  return { ...memory, woken, ...ManagedRuntime.make(layer).runSync(recordServices) };
}

const run = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.provide(effect, clockAt(new Date("2026-11-28T10:00:00Z"))));

describe("workflow events from record writes (spec 4.5)", () => {
  test("a new company records company.created in its transaction, then wakes dispatch", async () => {
    const env = setup();
    const id = createId("com");

    await run(env.companies.create(alice, { id, name: "Acme", domain: null }));

    expect(env.workflowEvents()).toEqual([
      {
        type: "company.created",
        workspaceId: "ws_a",
        subjectId: id,
        actorUserId: "user_alice",
        payload: {},
      },
    ]);
    expect(env.woken).toEqual(["company"]);
  });

  test("a refused write records nothing", async () => {
    const env = setup();

    await Effect.runPromiseExit(
      env.companies.create(outsider, { id: createId("com"), name: "Acme", domain: null }),
    );

    expect(env.workflowEvents()).toEqual([]);
  });

  test("contact.created only for a new contact, never for a merge into a duplicate", async () => {
    const env = setup();
    const first = createId("ctc");

    await run(
      env.records.contacts.create(alice, { id: first, first_name: "Ada", email: "ada@acme.io" }),
    );
    await run(
      env.records.contacts.create(
        alice,
        { id: createId("ctc"), first_name: "Ada", email: "ada@acme.io" },
        { onDuplicate: "merge" },
      ),
    );

    expect(env.workflowEvents().map((event) => [event.type, event.subjectId])).toEqual([
      ["contact.created", first],
    ]);
    expect(env.woken).toEqual(["contact"]);
  });

  test("deal.created, then deal.stage_changed only when the stage moves", async () => {
    const env = setup();
    const id = createId("del");
    const company = createId("com");

    await run(env.companies.create(alice, { id: company, name: "Acme", domain: null }));
    await run(env.records.deals.create(alice, { id, name: "Big deal", company_id: company }));
    await run(env.records.deals.update(alice, id, { name: "Bigger deal" }));
    await run(env.records.deals.update(alice, id, { stage: "contract_sent" }));

    expect(env.workflowEvents().map((event) => [event.type, event.subjectId])).toEqual([
      ["company.created", company],
      ["deal.created", id],
      ["deal.stage_changed", id],
    ]);
  });
});
