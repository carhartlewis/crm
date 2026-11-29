import { describe, expect, test } from "bun:test";
import {
  COLLAPSE_DISTANCE,
  createPaneStore,
  isClick,
  keyResize,
  LOGS_COLLAPSED_COOKIE,
  nextCollapsed,
  PANES,
  paneLimits,
  parsePaneSize,
  rawPaneSize,
  RESIZE_STEP,
  resolvePaneSize,
  settledPaneSize,
} from "./pane-resize.ts";

describe("paneLimits", () => {
  test("cuts the chat to half of the editor", () => {
    expect(paneLimits(PANES.chat, 1200)).toEqual({ min: 320, max: 600 });
  });

  test("keeps the spec's maximum in a wide editor", () => {
    expect(paneLimits(PANES.chat, 4000)).toEqual({ min: 320, max: 960 });
  });

  test("never lets the maximum fall under the minimum", () => {
    expect(paneLimits(PANES.chat, 500)).toEqual({ min: 320, max: 320 });
  });

  test("the detail has fixed limits", () => {
    expect(paneLimits(PANES.detail, 900)).toEqual({ min: 300, max: 520 });
  });
});

describe("resolvePaneSize", () => {
  const limits = { min: 300, max: 520 };

  test("follows the pointer between the limits", () => {
    expect(resolvePaneSize(400, limits, 340)).toEqual({ size: 400, zone: "free" });
  });

  test("sticks to the default within a few pixels of it", () => {
    expect(resolvePaneSize(344, limits, 340)).toEqual({ size: 340, zone: "default" });
  });

  test("resists past either limit", () => {
    const under = resolvePaneSize(260, limits, 340);
    const over = resolvePaneSize(560, limits, 340);

    expect(under.zone).toBe("min");
    expect(under.size).toBeLessThan(300);
    expect(under.size).toBeGreaterThan(260);
    expect(over.zone).toBe("max");
    expect(over.size).toBeGreaterThan(520);
    expect(over.size).toBeLessThan(560);
  });

  test("does not stick to a default outside the limits", () => {
    expect(resolvePaneSize(446, { min: 320, max: 400 }, 448).zone).toBe("max");
  });
});

describe("settledPaneSize", () => {
  const limits = { min: 300, max: 520 };

  test("clamps an overdrag to the limit", () => {
    expect(settledPaneSize(200, limits, 340)).toBe(300);
    expect(settledPaneSize(900, limits, 340)).toBe(520);
  });

  test("keeps the default it stuck to, and rounds a free size", () => {
    expect(settledPaneSize(337, limits, 340)).toBe(340);
    expect(settledPaneSize(410.6, limits, 340)).toBe(411);
  });
});

describe("rawPaneSize", () => {
  test("the chat grows to the right", () => {
    expect(rawPaneSize(PANES.chat, 448, 20)).toBe(468);
  });

  test("the detail and the logs grow against the pointer", () => {
    expect(rawPaneSize(PANES.detail, 340, 20)).toBe(320);
    expect(rawPaneSize(PANES.logs, 240, -30)).toBe(270);
  });
});

describe("nextCollapsed", () => {
  const threshold = PANES.logs.min - COLLAPSE_DISTANCE;

  test("collapses the logs past the minimum", () => {
    expect(nextCollapsed(PANES.logs, threshold - 1, false)).toBe(true);
    expect(nextCollapsed(PANES.logs, threshold + 1, false)).toBe(false);
  });

  test("opens them again only past the hysteresis", () => {
    expect(nextCollapsed(PANES.logs, threshold + 4, true)).toBe(true);
    expect(nextCollapsed(PANES.logs, threshold + 40, true)).toBe(false);
  });

  test("chat snaps closed and reopens at the sidebar thresholds", () => {
    expect(nextCollapsed(PANES.chat, 263, false)).toBe(true);
    expect(nextCollapsed(PANES.chat, 264, false)).toBe(false);
    expect(nextCollapsed(PANES.chat, 280, true)).toBe(true);
    expect(nextCollapsed(PANES.chat, 281, true)).toBe(false);
  });

  test("panes that do not collapse never do", () => {
    expect(nextCollapsed(PANES.detail, 0, false)).toBe(false);
  });
});

describe("isClick", () => {
  test("a press under 3px is a click", () => {
    expect(isClick(1, 2)).toBe(true);
    expect(isClick(3, 0)).toBe(false);
  });
});

describe("keyResize", () => {
  const detail = paneLimits(PANES.detail);

  test("arrows move the edge; the pane grows when that is its way", () => {
    expect(keyResize(PANES.chat, "ArrowRight", 448, { min: 320, max: 600 })).toBe(
      448 + RESIZE_STEP,
    );
    expect(keyResize(PANES.detail, "ArrowLeft", 340, detail)).toBe(340 + RESIZE_STEP);
    expect(keyResize(PANES.logs, "ArrowUp", 240, paneLimits(PANES.logs))).toBe(240 + RESIZE_STEP);
  });

  test("stays inside the limits", () => {
    expect(keyResize(PANES.detail, "ArrowRight", 305, detail)).toBe(300);
  });

  test("ignores the other axis and other keys", () => {
    expect(keyResize(PANES.chat, "ArrowUp", 448, detail)).toBeUndefined();
    expect(keyResize(PANES.logs, "Enter", 240, detail)).toBeUndefined();
  });
});

describe("parsePaneSize", () => {
  test("reads a size inside the limits", () => {
    expect(parsePaneSize(PANES.detail, "400")).toBe(400);
  });

  test("drops a missing, odd or out-of-range value", () => {
    expect(parsePaneSize(PANES.detail, undefined)).toBeUndefined();
    expect(parsePaneSize(PANES.detail, "wide")).toBeUndefined();
    expect(parsePaneSize(PANES.detail, "100")).toBeUndefined();
  });
});

/** A jar that keeps each cookie as the browser does: one name, one value. */
function fakeJar() {
  const values = new Map<string, string>();

  return {
    get cookie() {
      return [...values].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    set cookie(line: string) {
      const [pair = ""] = line.split(";");
      const [name = "", value = ""] = pair.split("=");

      values.set(name.trim(), value);
    },
  };
}

describe("createPaneStore", () => {
  test("gives the default until a size is kept", () => {
    const store = createPaneStore(fakeJar);

    expect(store.size("chat")).toBe(PANES.chat.default);
    expect(store.collapsed("logs")).toBe(false);
  });

  test("keeps a size and the collapsed state, and tells listeners", () => {
    const jar = fakeJar();
    const store = createPaneStore(() => jar);
    let calls = 0;

    const stop = store.subscribe(() => {
      calls += 1;
    });

    store.setSize("detail", 412.4);
    store.setCollapsed("logs", true);
    expect(store.collapsed("chat")).toBe(false);

    expect(store.size("detail")).toBe(412);
    expect(store.collapsed("logs")).toBe(true);
    expect(jar.cookie).toContain(`${LOGS_COLLAPSED_COOKIE}=true`);
    expect(calls).toBe(2);

    stop();
    store.setSize("detail", 300);

    expect(calls).toBe(2);
  });

  test("clamps a size it keeps", () => {
    const jar = fakeJar();
    const store = createPaneStore(() => jar);

    store.setSize("logs", 5000);

    expect(store.size("logs")).toBe(PANES.logs.max);
  });

  test("does nothing without a document", () => {
    const store = createPaneStore(() => undefined);

    store.setSize("chat", 500);

    expect(store.size("chat")).toBe(PANES.chat.default);
  });
});
