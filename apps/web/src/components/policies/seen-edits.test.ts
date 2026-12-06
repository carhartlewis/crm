import { expect, test } from "bun:test";
import { editUnseen, markEditSeen } from "./seen-edits.ts";

function memory() {
  const items = new Map<string, string>();

  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

test("an agent edit shows one time per version and person", () => {
  const store = memory();

  expect(editUnseen("ana", "v2", store)).toBe(true);
  markEditSeen("ana", "v2", store);
  expect(editUnseen("ana", "v2", store)).toBe(false);
  expect(editUnseen("ana", "v3", store)).toBe(true);
  expect(editUnseen("ben", "v2", store)).toBe(true);
});

test("without storage the edit never shows, so it cannot repeat", () => {
  expect(editUnseen("ana", "v2", null)).toBe(false);

  const blocked = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };

  expect(editUnseen("ana", "v2", blocked)).toBe(false);
  expect(() => markEditSeen("ana", "v2", blocked)).not.toThrow();
});
