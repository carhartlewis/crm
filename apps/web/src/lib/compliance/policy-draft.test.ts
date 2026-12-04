import { expect, test } from "bun:test";
import { PolicyDraft, recoverDraft, type DraftText } from "./policy-draft.ts";

const initial = { body: "Original", revision: 1 };
const noop = () => {};

test("a clean editor follows new revisions and ignores late ones", () => {
  const draft = new PolicyDraft(initial, null, async () => {}, noop, noop);
  draft.observe({ body: "Updated", revision: 2 });
  draft.observe(initial);
  expect(draft.text).toBe("Updated");
  expect(draft.editorKey).toBe(1);
});

test("conflicting edits remain recoverable and require an explicit choice", async () => {
  const writes: DraftText[] = [];

  const draft = new PolicyDraft(
    initial,
    null,
    async (edit) => {
      writes.push(edit);
    },
    noop,
    noop,
  );

  draft.edit("Mine");
  draft.observe({ body: "Theirs", revision: 2 });
  expect(draft.text).toBe("Mine");
  expect(await draft.flush()).toBe(false);
  expect(writes).toEqual([]);
  draft.resolve(true);
  expect(await draft.flush()).toBe(true);
  expect(writes).toEqual([{ body: "Mine", revision: 2 }]);
  expect(draft.local).toBeNull();
  draft.edit("Another edit");
  draft.observe({ body: "Newest", revision: 4 });
  draft.resolve(false);
  expect(draft.text).toBe("Newest");
  expect(draft.local).toBeNull();
});

test("typing during an in-flight save retains the new text and advances its base once", async () => {
  const pending = Promise.withResolvers<void>();
  const draft = new PolicyDraft(initial, null, () => pending.promise, noop, noop);
  draft.edit("First");
  const saving = draft.flush();
  draft.edit("Second");
  draft.observe({ body: "First", revision: 2 });
  pending.resolve();
  expect(await saving).toBe(true);
  expect(draft.local).toEqual({ body: "Second", revision: 2 });
  expect(draft.editorKey).toBe(0);
});

test.each([
  ["revisioned", recoverDraft('{"body":"Mine","revision":0}', null)],
  ["legacy", recoverDraft(null, "Mine")],
] as const)("a %s recovery preserves local edits until comparison", async (_name, recovered) => {
  const draft = new PolicyDraft(initial, recovered, async () => {}, noop, noop);
  expect(draft.text).toBe("Mine");
  expect(await draft.flush()).toBe(false);
  expect(draft.conflict).toBe(true);
});
