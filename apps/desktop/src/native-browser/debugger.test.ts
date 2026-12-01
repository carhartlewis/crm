import { expect, test } from "bun:test";
import { lazyDebugger, type PageDebugger } from "./debugger.ts";

/** A webview's debugger in memory: the commands that reach the page, and attach/detach calls. */
function memoryDebugger() {
  const log: string[] = [];
  let attached = false;

  const cdp: PageDebugger = {
    isAttached: () => attached,
    attach() {
      attached = true;
      log.push("attach");
    },
    detach() {
      attached = false;
      log.push("detach");
    },
    async sendCommand(method) {
      if (!attached) throw new Error("Not attached");
      log.push(method);

      return { ok: method };
    },
  };

  return { cdp, log };
}

test("connecting touches no page: setup waits until the agent reads or acts", async () => {
  const { cdp, log } = memoryDebugger();
  const driver = lazyDebugger(cdp);

  expect(await driver.send("Page.enable")).toEqual({});
  expect(await driver.send("Network.enable")).toEqual({});
  expect(log).toEqual([]);

  expect(await driver.send("Page.navigate", { url: "https://a.example" })).toEqual({
    ok: "Page.navigate",
  });
  expect(log).toEqual([
    "attach",
    "Emulation.setFocusEmulationEnabled",
    "Page.enable",
    "Network.enable",
    "Page.navigate",
  ]);
});

test("Runtime.enable and Debugger.enable never reach the page", async () => {
  const { cdp, log } = memoryDebugger();
  const driver = lazyDebugger(cdp);

  await driver.send("Runtime.evaluate", { expression: "1" });
  expect(await driver.send("Runtime.enable")).toEqual({});
  expect(await driver.send("Debugger.enable")).toEqual({});
  expect(log).not.toContain("Runtime.enable");
  expect(log).not.toContain("Debugger.enable");
});

test("releasing detaches; the next command attaches again with the same setup", async () => {
  const { cdp, log } = memoryDebugger();
  const driver = lazyDebugger(cdp);

  await driver.send("DOM.enable");
  await driver.send("Accessibility.getFullAXTree");
  driver.release();
  expect(cdp.isAttached()).toBe(false);

  log.length = 0;
  await driver.send("Accessibility.enable");
  expect(log).toEqual([]);

  await driver.send("DOM.disable");
  await driver.send("Accessibility.getFullAXTree");
  expect(log).toEqual([
    "attach",
    "Emulation.setFocusEmulationEnabled",
    "Accessibility.enable",
    "Accessibility.getFullAXTree",
  ]);
});

test("commands sent together attach once", async () => {
  const { cdp, log } = memoryDebugger();
  const driver = lazyDebugger(cdp);

  await Promise.all([driver.send("DOM.getDocument"), driver.send("Page.getLayoutMetrics")]);
  expect(log.filter((each) => each === "attach")).toHaveLength(1);
  expect(log).toContain("DOM.getDocument");
  expect(log).toContain("Page.getLayoutMetrics");
});
