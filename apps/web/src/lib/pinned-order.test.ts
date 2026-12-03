import { describe, expect, test } from "bun:test";
import { moveItem, normalizeOrder, parseStoredOrder } from "./pinned-order.ts";

describe("normalizeOrder", () => {
  const first = "chat:cht_0123456789ABCDEFGHIJKLMN";
  const second = "chat:cht_ABCDEFGHIJKLMN0123456789";

  test("keeps pinned chats in their saved order", () => {
    expect(normalizeOrder([second, first])).toEqual([second, first]);
  });

  test("drops page pins: tabs are fixed and never in the order", () => {
    expect(normalizeOrder(["page:companies", first, "page:workflows", "workflows"])).toEqual([
      first,
    ]);
  });

  test("drops pins of kinds the sidebar no longer shows", () => {
    expect(normalizeOrder(["space:spc_0123456789ABCDEFGHIJKLMN", first])).toEqual([first]);
  });

  test("drops unknown and duplicate keys, and survives garbage", () => {
    expect(normalizeOrder(["reports", "chat:nope", first, first])).toEqual([first]);
    expect(normalizeOrder([])).toEqual([]);
  });
});

describe("parseStoredOrder", () => {
  test("reads a JSON list of strings and treats anything else as empty", () => {
    expect(parseStoredOrder('["chat:a", 3, "chat:b"]')).toEqual(["chat:a", "chat:b"]);
    expect(parseStoredOrder('{"not":"a list"}')).toEqual([]);
    expect(parseStoredOrder("not json")).toEqual([]);
    expect(parseStoredOrder(null)).toEqual([]);
  });
});

describe("moveItem", () => {
  test("moves down and up, shifting the items between", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  test("leaves the input untouched", () => {
    const items = ["a", "b"];

    moveItem(items, 0, 1);

    expect(items).toEqual(["a", "b"]);
  });
});
