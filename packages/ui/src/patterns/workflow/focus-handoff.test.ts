import { describe, expect, test } from "bun:test";
import { createFocusHandoff } from "./focus-handoff";

/** A frame that holds focus when the active element is its name. */
function frame(name: string, log: string[]) {
  return {
    contains: (other: string | null) => other === name,
    focus: () => log.push(`focus ${name}`),
  };
}

describe("createFocusHandoff", () => {
  test("the new frame takes focus when the old one held it", () => {
    const log: string[] = [];
    const focused = { name: "old" };

    const ref = createFocusHandoff<string>({
      activeElement: () => focused.name,
      defer: () => undefined,
    });

    const cleanup = ref(frame("old", log));

    cleanup?.();
    focused.name = "body";
    ref(frame("new", log));

    expect(log).toEqual(["focus new"]);
  });

  test("does nothing when the old frame did not hold focus", () => {
    const log: string[] = [];

    const ref = createFocusHandoff<string>({
      activeElement: () => "input",
      defer: () => undefined,
    });

    ref(frame("old", log))?.();

    ref(frame("new", log));

    expect(log).toEqual([]);
  });

  test("the note ends with the commit, so a later canvas does not take focus", () => {
    const log: string[] = [];
    const deferred: (() => void)[] = [];

    const ref = createFocusHandoff<string>({
      activeElement: () => "old",
      defer: (run) => deferred.push(run),
    });

    ref(frame("old", log))?.();

    for (const run of deferred) run();

    ref(frame("later", log));

    expect(log).toEqual([]);
  });
});
