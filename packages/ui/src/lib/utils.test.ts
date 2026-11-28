import { expect, test } from "bun:test";
import { cn } from "./utils";

test("a colour never drops a size from the type scale", () => {
  expect(cn("truncate text-label text-muted-foreground")).toBe(
    "truncate text-label text-muted-foreground",
  );
  expect(cn("text-caption text-foreground")).toBe("text-caption text-foreground");
});

test("a later size from the type scale replaces an earlier size", () => {
  expect(cn("text-sm text-label")).toBe("text-label");
  expect(cn("text-body text-heading-16")).toBe("text-heading-16");
});
