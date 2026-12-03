import { describe, expect, test } from "bun:test";
import { Option, Result, Schema } from "effect";
import contract from "../prisma/contract.json";
import { COMPLIANCE_SETS, isHubProducer, isOneOf, TaskProducer } from "./index.ts";

const LiteralDefault = Schema.Struct({ kind: Schema.Literal("literal"), value: Schema.String });

const tables = contract.storage.namespaces.public.entries.table;

const columnOf = (path: string) => {
  const [table, column] = path.split(".");
  const entry = Object.entries(tables).find(([name]) => name === table)?.[1];

  return entry && column
    ? Object.entries(entry.columns).find(([name]) => name === column)?.[1]
    : undefined;
};

describe("compliance value sets", () => {
  test("each names a text column, and a column default is one of its values", () => {
    for (const [path, set] of Object.entries(COMPLIANCE_SETS)) {
      const column = columnOf(path);

      expect(column?.dataType).toBe("pg/text");

      const fallback = Schema.decodeUnknownOption(LiteralDefault)(
        column && "default" in column ? column.default : undefined,
      );

      if (Option.isSome(fallback)) expect(isOneOf(set.values, fallback.value.value)).toBe(true);
    }
  });

  test("task producers are member, agent, workflow or a hub listener", () => {
    const decode = Schema.decodeUnknownResult(TaskProducer);

    for (const producer of ["member", "agent", "workflow", "hub:tasks", "hub:control-state"]) {
      expect(Result.isSuccess(decode(producer))).toBe(true);
    }

    for (const producer of ["hub:", "hub:Tasks", "system"]) {
      expect(Result.isFailure(decode(producer))).toBe(true);
    }

    expect(isHubProducer("hub:tasks")).toBe(true);
    expect(isHubProducer("member")).toBe(false);
  });
});
