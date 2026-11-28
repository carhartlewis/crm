import { describe, expect, test } from "bun:test";
import {
  createWidthStore,
  DOCK_MIN,
  editorLayout,
  layoutParts,
  type Measurable,
  SPLIT_MIN,
} from "./editor-layout.ts";

describe("editorLayout", () => {
  test("splits from 64rem, and before the first measure", () => {
    expect(editorLayout(null)).toBe("split");
    expect(editorLayout(SPLIT_MIN)).toBe("split");
  });

  test("uses tabs below 64rem and a sheet for the detail below 42rem", () => {
    expect(editorLayout(SPLIT_MIN - 1)).toBe("tabs");
    expect(editorLayout(DOCK_MIN)).toBe("tabs");
    expect(editorLayout(DOCK_MIN - 1)).toBe("narrow");
  });
});

describe("layoutParts", () => {
  test("the split docks the detail and keeps the canvas in layers", () => {
    expect(layoutParts("split")).toEqual({ split: true, stacked: false, dockDetail: true });
  });

  test("tabs stack the canvas; narrow also moves the detail to a sheet", () => {
    expect(layoutParts("tabs")).toEqual({ split: false, stacked: true, dockDetail: true });
    expect(layoutParts("narrow")).toEqual({ split: false, stacked: true, dockDetail: false });
  });
});

/** What the fake observer holds: how to push a new width, and whether it was stopped. */
interface FakeWatch {
  push: (width: number) => void;
  stopped: boolean;
}

/** A width store on a fake observer, attached to an element `first` pixels wide. */
function setup(first: number) {
  const watch: FakeWatch = { push: () => undefined, stopped: false };

  const store = createWidthStore<Measurable>((_, onWidth) => {
    watch.push = onWidth;

    return () => {
      watch.stopped = true;
    };
  });

  const cleanup = store.ref({ getBoundingClientRect: () => ({ width: first }) });

  return {
    store,
    push: (width: number) => watch.push(width),
    cleanup,
    stopped: () => watch.stopped,
  };
}

describe("createWidthStore", () => {
  test("measures on attach", () => {
    const { store } = setup(800);

    expect(store.width()).toBe(800);
    expect(store.layout()).toBe("tabs");
  });

  test("tells listeners only when the layout changes", () => {
    const { store, push } = setup(1200);
    let calls = 0;

    store.subscribe(() => {
      calls += 1;
    });

    push(1100);
    push(1050);

    expect(calls).toBe(0);

    push(900);
    push(600);

    expect(calls).toBe(2);
    expect(store.layout()).toBe("narrow");
  });

  test("stops watching on cleanup", () => {
    const { cleanup, stopped } = setup(1200);

    cleanup?.();

    expect(stopped()).toBe(true);
  });
});
