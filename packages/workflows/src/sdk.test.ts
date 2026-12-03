import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { STEP_EVENTS } from "./events.ts";
import { RETIRED_PRESETS } from "./presets.ts";
import { type JsonSchema, type SdkTool, schemaToType, sdkTypes, SDK_TYPES } from "./sdk.ts";

/** A JSON Schema the way the gateway makes one, from an Effect Schema. */
const jsonSchemaOf = (schema: Schema.Top): JsonSchema => {
  // SAFETY: toJsonSchemaDocument returns a JSON Schema object; JsonSchema names the keywords read here.
  return Schema.toJsonSchemaDocument(schema).schema as JsonSchema;
};

const Entity = Schema.String.annotate({ description: "company, contact, deal" });

/** The tools the presets call, with input schemas copied from comp-tools.ts and field-tools.ts. */
const TOOLS: SdkTool[] = [
  {
    name: "sync_google_mail",
    description: "Sync mailbox history.",
    readOnly: false,
    inputSchema: jsonSchemaOf(Schema.Struct({ owner: Schema.optional(Schema.String) })),
  },
  {
    name: "get_company",
    description: "One company in the CRM.",
    readOnly: true,
    inputSchema: jsonSchemaOf(Schema.Struct({ id: Schema.String })),
  },
  {
    name: "get_contact",
    description: "One contact.",
    readOnly: true,
    inputSchema: jsonSchemaOf(Schema.Struct({ id: Schema.String })),
  },
  {
    name: "get_deal",
    description: "One deal.",
    readOnly: true,
    inputSchema: jsonSchemaOf(Schema.Struct({ id: Schema.String })),
  },
  {
    name: "list_fields",
    description: "The workspace's custom fields.",
    readOnly: true,
    inputSchema: jsonSchemaOf(
      Schema.Struct({ entity: Entity, record_id: Schema.optional(Schema.String) }),
    ),
  },
  ...(["list_companies", "list_contacts", "list_deals"] as const).map((name) => ({
    name,
    description: "A list.",
    readOnly: true,
    inputSchema: jsonSchemaOf(
      Schema.Struct({
        query: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
      }),
    ),
  })),
  {
    name: "set_field_value",
    description: "Fill one custom field.",
    readOnly: false,
    inputSchema: jsonSchemaOf(
      Schema.Struct({
        field: Schema.String,
        record_id: Schema.String,
        value: Schema.NullOr(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
      }),
    ),
  },
];

describe("schemaToType", () => {
  test("maps the JSON Schema keywords to TypeScript", () => {
    const schema: JsonSchema = {
      type: "object",
      properties: {
        id: { type: "string", description: "The ID." },
        "odd-name": { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
        pair: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] },
        mode: { enum: ["a", "b"] },
        fixed: { const: 3 },
        either: { anyOf: [{ type: "string" }, { type: "null" }] },
        both: { type: ["string", "null"] },
        rest: { type: "object", additionalProperties: { type: "boolean" } },
        ref: { $ref: "#/$defs/Thing" },
      },
      required: ["id"],
      $defs: { Thing: { type: "object", properties: { x: { type: "number" } }, required: ["x"] } },
    };

    expect(schemaToType(schema, schema)).toBe(`{
  /** The ID. */
  id: string;
  "odd-name"?: number;
  tags?: string[];
  pair?: [string, number];
  mode?: "a" | "b";
  fixed?: 3;
  either?: string | null;
  both?: string | null;
  rest?: {
    [key: string]: boolean;
  };
  ref?: {
    x: number;
  };
}`);
  });

  test("an unknown shape gives unknown", () => {
    expect(schemaToType({}, {})).toBe("unknown");
    expect(schemaToType({ $ref: "#/$defs/Missing" }, {})).toBe("unknown");
  });
});

describe("SDK_TYPES", () => {
  test("CompEventType is the catalog's customer and retired events", () => {
    const declared = SDK_TYPES.match(/type CompEventType =([^;]*);/)?.[1] ?? "";
    const named = [...declared.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

    expect(named).toEqual([...STEP_EVENTS]);
    expect(named).toContain("control.state_changed");
    expect(named).not.toContain("control_signal.changed");
  });
});

describe("sdkTypes", () => {
  test("adds one method per tool, sorted, with its description and kind", () => {
    const text = sdkTypes(TOOLS);

    expect(text).toContain(SDK_TYPES);
    expect(text).toContain(
      "  get_company(input: {\n    id: string;\n  }): Promise<CompToolOutput>;",
    );
    expect(text).toContain("Writes. In a preview it returns a stub and is recorded as would-do.");
    expect(text.indexOf("get_company(")).toBeLessThan(text.indexOf("list_fields("));
    expect(text).toContain("list_companies(input?: {");
  });

  describe("typechecks step code with bun check", () => {
    let root = "";

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "comp-sdk-check-"));
      await writeFile(join(root, "sdk.d.ts"), sdkTypes(TOOLS));
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            target: "ESNext",
            module: "Preserve",
            moduleResolution: "Bundler",
            lib: ["ESNext"],
            types: [],
            skipLibCheck: false,
          },
          include: ["*.ts"],
        }),
      );
    });

    afterAll(async () => {
      await rm(root, { recursive: true, force: true });
    });

    const check = async (files: Record<string, string>) => {
      await Promise.all(
        Object.entries(files).map(([name, code]) => writeFile(join(root, name), code)),
      );

      const child = Bun.spawn(["bun", "check", "--no-script", "--project", "tsconfig.json"], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });

      const output = await new Response(child.stdout).text();

      await Promise.all(Object.keys(files).map((name) => rm(join(root, name))));

      return { code: await child.exited, output };
    };

    test("every preset step's code typechecks against the generated SDK", async () => {
      const files: Record<string, string> = {};

      for (const preset of RETIRED_PRESETS)
        for (const node of preset.definition.nodes)
          if (node.code !== null) files[`${preset.key}-${node.key}.ts`] = node.code;

      const result = await check(files);

      expect(result.output).not.toContain("<error");
      expect(result.code).toBe(0);
    }, 30_000);

    test("a wrong tool input, a bad emit and a misspelt field fail", async () => {
      const result = await check({
        "bad.ts": `export default async function ({ inputs, comp }: Step) {
  await comp.tools.get_company({ id: 42 });
  await comp.tools.list_fields({ entity: "company", recordId: "x" });
  comp.emit("company.created", "com_1");
  return comp.wait({ for: "3d", state: { seen: inputs.items?.length ?? 0 } });
}
`,
      });

      expect(result.code).not.toBe(0);
      expect(result.output).toMatch(/line="2"|bad\.ts\(2,/);
      expect(result.output).toMatch(/line="3"|bad\.ts\(3,/);
      expect(result.output).toMatch(/line="4"|bad\.ts\(4,/);
      expect(result.output).not.toMatch(/line="5"|bad\.ts\(5,/);
    }, 30_000);
  });
});
