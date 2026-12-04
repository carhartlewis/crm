import { describe, expect, test } from "bun:test";
import { fitRowCount, rememberTallest } from "./fit-rows";

const TABLE = { headerHeight: 42, rowHeight: 45, footerHeight: 44 };

describe("fitRowCount", () => {
  test("gives the number of whole rows that fit below the header and above the pages", () => {
    expect(fitRowCount({ ...TABLE, height: 581 })).toBe(11);
  });

  test("does not count a row that only fits in part", () => {
    expect(fitRowCount({ ...TABLE, height: 580 })).toBe(10);
  });

  test("shows one row or more when the space is too small", () => {
    expect(fitRowCount({ ...TABLE, height: 20 })).toBe(1);
  });
});

describe("rememberTallest", () => {
  // Facts that wrap: three rows of 113 px, and a fourth of 132 px on the next page.
  const box = { headerHeight: 42, height: 570 };

  function pageSize(rowHeight: number, footerHeight: number) {
    return fitRowCount({ ...box, rowHeight, footerHeight });
  }

  test("keeps a page size once a taller row was seen, so the page does not flip", () => {
    const tall = rememberTallest(null, 800, { rowHeight: 132, footerHeight: 30 });
    const short = rememberTallest(tall, 800, { rowHeight: 113, footerHeight: 40 });

    // Sized by its own rows, the short page would take a fourth row, and the tall row back.
    expect(pageSize(113, 40)).toBe(4);
    expect(pageSize(132, 30)).toBe(3);
    expect(pageSize(short.rowHeight, short.footerHeight)).toBe(3);
    expect(short).toEqual({ width: 800, rowHeight: 132, footerHeight: 40 });
  });

  test("counts a page without rows or pager as nothing measured", () => {
    const seen = rememberTallest(null, 800, { rowHeight: 113, footerHeight: 40 });

    expect(rememberTallest(seen, 800, { rowHeight: 0, footerHeight: 0 })).toEqual(seen);
  });

  test("measures again at a new width, where rows wrap differently", () => {
    const narrow = rememberTallest(null, 600, { rowHeight: 132, footerHeight: 40 });

    expect(rememberTallest(narrow, 900, { rowHeight: 70, footerHeight: 40 })).toEqual({
      width: 900,
      rowHeight: 70,
      footerHeight: 40,
    });
  });
});
