import { describe, expect, test } from "bun:test";
import { createId } from "@comp/core/ids";
import { Effect, Layer, ManagedRuntime } from "effect";
import { FieldStore } from "./fields-store.ts";
import { createMemoryFieldStore } from "./fields-store-memory.ts";
import { fieldTools } from "./field-tools.ts";
import type { ToolAnswer, ToolArguments } from "../comp-tools/agent-tool.ts";
import { Fields } from "./fields.ts";

const company = createId("com");

function setup() {
  const memory = createMemoryFieldStore({
    members: ["ws_a:user_alice"],
    records: [`company:ws_a:${company}`],
  });

  const fields = ManagedRuntime.make(
    Fields.layer.pipe(Layer.provide(Layer.succeed(FieldStore, memory.store))),
  ).runSync(
    Effect.gen(function* () {
      return yield* Fields;
    }),
  );

  const tools = fieldTools(fields, { userId: "user_alice", workspaceId: "ws_a" }, () =>
    Effect.succeed({ industry: ["Biotechnology"], country: ["US"], city: ["US|Seattle"] }),
  );

  const call = (name: string, args: ToolArguments) => {
    const found = tools.find((entry) => entry.tool.name === name);

    if (!found) throw new Error(`No tool ${name}`);

    return Effect.runPromise(found.call(args));
  };

  return { memory, fields, tools, call };
}

/** A tool result's JSON text. */
function textOf(result: ToolAnswer) {
  const [first] = result.content;

  return first?.type === "text" ? first.text : "";
}

describe("field tools", () => {
  test("list is read-only, set is a write", () => {
    const { tools } = setup();

    expect(tools.map((entry) => [entry.tool.name, entry.tool.annotations?.readOnlyHint])).toEqual([
      ["comp__list_fields", true],
      ["comp__set_field_value", false],
    ]);
  });

  test("the agent lists fields and fills one by key", async () => {
    const { memory, fields, call } = setup();
    const id = createId("fdf");

    await Effect.runPromise(
      fields.create(
        { userId: "user_alice", activeWorkspaceId: "ws_a" },
        { id, entity: "company", label: "Seats", type: "number", agent_brief: "Paid seats." },
      ),
    );

    const listed = await call("comp__list_fields", { entity: "company" });

    expect(JSON.parse(textOf(listed))).toMatchObject({
      entity: "company",
      standardFields: { industry: ["Biotechnology"], country: ["US"], city: [] },
      fields: [{ key: "seats", brief: "Paid seats.", agentFilled: true }],
    });

    const cities = await call("comp__list_fields", {
      entity: "company",
      country: "USA",
      city_query: "seat",
    });

    expect(JSON.parse(textOf(cities))).toMatchObject({ standardFields: { city: ["Seattle"] } });

    const set = await call("comp__set_field_value", {
      entity: "company",
      field: "seats",
      record_id: company,
      value: 120,
    });

    expect(set.isError).toBeUndefined();
    expect([...memory.values().values()]).toMatchObject([{ number: "120", setBy: "agent" }]);

    const bad = await call("comp__set_field_value", {
      entity: "company",
      field: "seats",
      record_id: company,
      value: "many",
    });

    expect(bad).toMatchObject({ isError: true });
  });
});
