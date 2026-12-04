import { describe, expect, test } from "bun:test";
import { peopleViewParser } from "./people-views.ts";

describe("People views in the URL", () => {
  test("?view=devices opens the Devices view; the people list is the default", () => {
    expect(peopleViewParser.parse("devices")).toBe("devices");
    expect(peopleViewParser.parse("people")).toBe("people");
    expect(peopleViewParser.parse("pentests")).toBeNull();
    expect(peopleViewParser.defaultValue).toBe("people");
  });
});
