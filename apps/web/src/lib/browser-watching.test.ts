import { expect, test } from "bun:test";
import { WATCHING_MS, watchWhileVisible } from "./browser-watching.ts";

function fakeClock() {
  let hidden = false;
  let tick: (() => void) | undefined;
  let interval: number | undefined;

  return {
    clock: {
      hidden: () => hidden,
      every(run: () => void, ms: number) {
        tick = run;
        interval = ms;

        return () => {
          tick = undefined;
        };
      },
    },
    hide: (next: boolean) => {
      hidden = next;
    },
    tick: () => tick?.(),
    interval: () => interval,
  };
}

test("a pane says it watches at once and every 2 s while the document is visible", () => {
  const fake = fakeClock();
  let sent = 0;

  const stop = watchWhileVisible(() => sent++, fake.clock);

  expect(sent).toBe(1);
  expect(fake.interval()).toBe(WATCHING_MS);
  fake.tick();
  fake.tick();
  expect(sent).toBe(3);

  // A hidden window shows nothing, so it says nothing.
  fake.hide(true);
  fake.tick();
  expect(sent).toBe(3);

  fake.hide(false);
  fake.tick();
  expect(sent).toBe(4);

  stop();
  fake.tick();
  expect(sent).toBe(4);
});

test("a pane that opens while the document is hidden says nothing until it shows", () => {
  const fake = fakeClock();
  let sent = 0;

  fake.hide(true);
  watchWhileVisible(() => sent++, fake.clock);
  expect(sent).toBe(0);

  fake.hide(false);
  fake.tick();
  expect(sent).toBe(1);
});
