import { expect, test } from "bun:test";
import { resolveProfile, validateOptions } from "./index.ts";

test("country aliases and country-scoped city choices", () => {
  for (const name of ["USA", "us", "United States"])
    expect(resolveProfile("country", name, {})).toBe("US");
  expect(resolveProfile("country", "US", { country: ["GB"] })).toBeUndefined();
  expect(resolveProfile("city", "Portland", {}, "US")).toBeUndefined();
  expect(resolveProfile("city", "Portland, Oregon", {}, "US")).toBe("Portland, Oregon");
  expect(validateOptions("city", ["USA|Seattle"])).toEqual({ ok: true, value: ["US|Seattle"] });
  expect(resolveProfile("city", "Seattle", { city: ["GB|London"] }, "US")).toBeUndefined();
  expect(validateOptions("country", ["US", "United States"]).ok).toBe(false);
});

test("reports resolve only inside a single whole-number band", () => {
  for (const value of ["73", "51–200", "60-99"])
    expect(resolveProfile("employee_count", value, {})).toBe("51-200");

  for (const value of ["unknown", "-5", "3.4", "200-210", "9999999999999999999"])
    expect(resolveProfile("employee_count", value, {})).toBeUndefined();
  expect(resolveProfile("employee_count", "15,000", {})).toBe("10001+");
});
