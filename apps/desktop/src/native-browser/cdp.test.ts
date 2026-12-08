import { expect, test } from "bun:test";
import {
  CAPTURE_WIDTH,
  cdpConnection,
  type BrowserTab,
  type BrowserTabs,
  type CdpParams,
  wideScreenshot,
} from "./cdp.ts";
import { NATIVE_HOLD_WAIT_MS } from "./hold.ts";

/** A chat's tabs in memory: each tab echoes the commands it gets and can emit events. */
function memoryTabs() {
  const tabs: (BrowserTab & { emit(method: string, params: CdpParams): void; sent: string[] })[] =
    [];

  const listeners = new Set<Parameters<BrowserTabs["onChange"]>[0]>();
  let next = 0;

  const make = (url: string) => {
    const eventListeners = new Set<(method: string, params: CdpParams) => void>();
    const sent: string[] = [];

    const tab = {
      id: `TAB${++next}`,
      url: () => url,
      title: () => `Tab ${next}`,
      sent,
      async send(method: string) {
        sent.push(method);

        if (method === "Browser.close") throw new Error("nope");

        return { echoed: method };
      },
      onEvent(listener: (method: string, params: CdpParams) => void) {
        eventListeners.add(listener);

        return () => eventListeners.delete(listener);
      },
      emit(method: string, params: CdpParams) {
        for (const listener of eventListeners) listener(method, params);
      },
    };

    tabs.push(tab);

    for (const listener of listeners) listener("created", tab);

    return tab;
  };

  const value: BrowserTabs = {
    list: () => tabs,
    create: async (url) => make(url),
    close(id) {
      const index = tabs.findIndex((tab) => tab.id === id);
      const [tab] = tabs.splice(index, 1);

      if (tab) for (const listener of listeners) listener("destroyed", tab);
    },
    activate() {},
    onChange(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };

  return { tabs, value };
}

function connect() {
  const memory = memoryTabs();
  const received: CdpParams[] = [];

  const connection = cdpConnection(memory.value, (line) => received.push(JSON.parse(line)), {
    product: "Chrome/140.0.0.0",
    userAgent: "Mozilla/5.0",
  });

  const call = async (message: CdpParams) => {
    await connection.message(JSON.stringify(message));

    return received.find((each) => each["id"] === message["id"]);
  };

  return { ...memory, received, call, connection };
}

test("a fresh browser offers one blank page to drive, and discovery announces it", async () => {
  const { call, received, tabs } = connect();

  expect(await call({ id: 1, method: "Browser.getVersion" })).toMatchObject({
    result: { protocolVersion: "1.3", product: "Chrome/140.0.0.0" },
  });
  await call({ id: 2, method: "Target.setDiscoverTargets", params: { discover: true } });
  expect(tabs).toHaveLength(1);
  expect(received).toContainEqual({
    method: "Target.targetCreated",
    params: {
      targetInfo: expect.objectContaining({ targetId: "TAB1", type: "page", url: "about:blank" }),
    },
  });
});

test("attaching gives a flat session: page commands reach the tab, events come back", async () => {
  const { call, received, tabs } = connect();
  await call({ id: 1, method: "Target.getTargets" });

  const attached = await call({
    id: 2,
    method: "Target.attachToTarget",
    params: { targetId: "TAB1", flatten: true },
  });

  const sessionId = String(Object(attached?.["result"])["sessionId"]);
  expect(sessionId).toMatch(/^[0-9A-F]{32}$/);

  expect(
    await call({ id: 3, method: "Page.navigate", params: { url: "https://a.example" }, sessionId }),
  ).toEqual({
    id: 3,
    result: { echoed: "Page.navigate" },
    sessionId,
  });

  // Child targets aren't exposed: a no-op in the session.
  expect(await call({ id: 4, method: "Target.setAutoAttach", params: {}, sessionId })).toEqual({
    id: 4,
    result: {},
    sessionId,
  });

  tabs[0]?.emit("Page.loadEventFired", { timestamp: 1 });
  expect(received).toContainEqual({
    method: "Page.loadEventFired",
    params: { timestamp: 1 },
    sessionId,
  });
  expect(tabs[0]?.sent).toEqual(["Page.navigate"]);
});

test("an evidence capture's full-page screenshot reaches the tab (ADR 0058)", async () => {
  const { call, tabs } = connect();
  await call({ id: 1, method: "Target.getTargets" });

  const attached = await call({
    id: 2,
    method: "Target.attachToTarget",
    params: { targetId: "TAB1", flatten: true },
  });

  const sessionId = String(Object(attached?.["result"])["sessionId"]);

  // What agent-browser sends for `screenshot --full`: the page's size, then one capture past the
  // viewport. Neither is refused nor a no-op, so the capture is the whole page.
  await call({ id: 3, method: "Page.getLayoutMetrics", sessionId });

  expect(
    await call({
      id: 4,
      method: "Page.captureScreenshot",
      params: {
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: 756, height: 13608, scale: 1 },
      },
      sessionId,
    }),
  ).toEqual({ id: 4, result: { echoed: "Page.captureScreenshot" }, sessionId });
  // The bridge measures the page itself before the shot (`wideScreenshot`); this tab reports no
  // layout, so the shot goes through as sent.
  expect(tabs[0]?.sent).toEqual([
    "Page.getLayoutMetrics",
    "Page.getLayoutMetrics",
    "Page.captureScreenshot",
  ]);
});

test("createTarget opens a tab; closing it detaches its sessions", async () => {
  const { call, received } = connect();
  await call({ id: 1, method: "Target.setDiscoverTargets", params: { discover: true } });

  const created = await call({
    id: 2,
    method: "Target.createTarget",
    params: { url: "https://b.example" },
  });

  const targetId = String(Object(created?.["result"])["targetId"]);
  const attached = await call({ id: 3, method: "Target.attachToTarget", params: { targetId } });
  const sessionId = String(Object(attached?.["result"])["sessionId"]);

  await call({ id: 4, method: "Target.closeTarget", params: { targetId } });
  expect(received).toContainEqual({
    method: "Target.detachedFromTarget",
    params: { sessionId, targetId },
  });
  expect(received).toContainEqual({ method: "Target.targetDestroyed", params: { targetId } });
});

test("browser-level methods it doesn't offer are refused, and so are unknown sessions", async () => {
  const { call } = connect();

  expect(await call({ id: 1, method: "Browser.close" })).toMatchObject({
    error: { message: "Browser.close is not available" },
  });
  expect(await call({ id: 2, method: "Target.createBrowserContext" })).toMatchObject({
    error: { message: "Target.createBrowserContext is not available" },
  });
  expect(await call({ id: 4, method: "Target.getTargets" })).toBeDefined();

  const attached = await call({
    id: 5,
    method: "Target.attachToTarget",
    params: { targetId: "TAB1" },
  });

  const sessionId = String(Object(attached?.["result"])["sessionId"]);

  const refused = ["Page.setDownloadBehavior", "DOM.setFileInputFiles", "Network.getAllCookies"];

  const answers = await Promise.all(
    refused.map((method, index) => call({ id: 10 + index, method, sessionId })),
  );

  expect(answers).toMatchObject(
    refused.map((method) => ({ error: { message: `${method} is not available` } })),
  );

  expect(await call({ id: 3, method: "Runtime.evaluate", sessionId: "NOPE" })).toMatchObject({
    error: { message: "No such session" },
    sessionId: "NOPE",
  });
});

test("when the agent's driver disconnects, the tabs it attached to release their debuggers", async () => {
  const { call, connection, tabs } = connect();
  await call({ id: 1, method: "Target.getTargets" });
  await call({ id: 2, method: "Target.attachToTarget", params: { targetId: "TAB1" } });

  let released = 0;
  const [tab] = tabs;

  if (tab) tab.release = () => void released++;
  connection.close();
  expect(released).toBe(1);
});

/** A tab whose page lays out at `width` until an override says otherwise; it records each call. */
function layoutTab(width: number) {
  const calls: { method: string; params: CdpParams | undefined }[] = [];
  let shown = width;

  const tab: BrowserTab = {
    id: "TAB1",
    url: () => "https://admin.google.com/ac/users",
    title: () => "Users",
    async send(method, params): Promise<CdpParams> {
      calls.push({ method, params });

      if (method === "Emulation.setDeviceMetricsOverride") shown = Number(params?.["width"]);

      if (method === "Emulation.clearDeviceMetricsOverride") shown = width;

      if (method === "Page.getLayoutMetrics")
        return {
          cssLayoutViewport: { clientWidth: shown, clientHeight: 700 },
          cssContentSize: { width: shown, height: shown < 1000 ? 4000 : 2400 },
        };

      return { data: "png" };
    },
    onEvent: () => () => undefined,
  };

  return { tab, calls };
}

test("a screenshot of a narrow pane lays the page out at desktop width, then gives the pane back", async () => {
  const { tab, calls } = layoutTab(620);

  await wideScreenshot(
    tab,
    { format: "png", captureBeyondViewport: true },
    { settle: async () => {} },
  );

  expect(calls.map((call) => call.method)).toEqual([
    "Page.getLayoutMetrics",
    "Emulation.setDeviceMetricsOverride",
    "Page.getLayoutMetrics",
    "Page.captureScreenshot",
    "Emulation.clearDeviceMetricsOverride",
  ]);
  expect(calls[1]?.params).toMatchObject({ width: CAPTURE_WIDTH, height: 900, mobile: false });
  // The whole page, measured at the capture width.
  expect(calls[3]?.params).toMatchObject({
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: CAPTURE_WIDTH, height: 2400, scale: 1 },
  });
});

test("a pane already as wide as a desktop is captured as it is", async () => {
  const { tab, calls } = layoutTab(1600);

  await wideScreenshot(tab, { format: "png" }, { settle: async () => {} });

  expect(calls.map((call) => call.method)).toEqual([
    "Page.getLayoutMetrics",
    "Page.captureScreenshot",
  ]);
});

/** Decodes any part of a screenshot as one pixel: enough to join parts that never arrive. */
const onePixel = () => ({ width: 1, height: 1, bgra: new Uint8Array(4) });

type Calls = ReturnType<typeof layoutTab>["calls"];

/** A hold that records when it starts and ends among the tab's calls. */
function recordedHold(calls: Calls, answer: "at-once" | "never" = "at-once") {
  const held: string[] = [];

  const hold = (tabId: string) => {
    held.push(tabId);
    calls.push({ method: "hold", params: undefined });

    if (answer === "never") return new Promise<() => void>(() => undefined);

    return Promise.resolve(() => void calls.push({ method: "release", params: undefined }));
  };

  return { hold, held };
}

test("a narrow pane's view is held still from before the page widens until it is back (ADR 0065)", async () => {
  const { tab, calls } = layoutTab(620);
  const { hold, held } = recordedHold(calls);

  await wideScreenshot(tab, { format: "png" }, { settle: async () => {}, hold });

  expect(held).toEqual(["TAB1"]);
  expect(calls.map((call) => call.method)).toEqual([
    "Page.getLayoutMetrics",
    "hold",
    "Emulation.setDeviceMetricsOverride",
    "Page.getLayoutMetrics",
    "Page.captureScreenshot",
    "Emulation.clearDeviceMetricsOverride",
    "release",
  ]);
});

test("a capture that throws still gives the pane its size back, then releases the hold", async () => {
  const { tab, calls } = layoutTab(620);
  const { hold } = recordedHold(calls);
  const send = tab.send;
  let tiles = 0;

  tab.send = async (method, params) => {
    if (method === "Page.captureScreenshot" && ++tiles === 2) {
      calls.push({ method, params });
      throw new Error("The tab closed");
    }

    return send(method, params);
  };

  await expect(
    wideScreenshot(
      tab,
      { format: "png", captureBeyondViewport: true },
      { settle: async () => {}, hold, decodePng: onePixel },
    ),
  ).rejects.toThrow("The tab closed");

  expect(calls.map((call) => call.method)).toEqual([
    "Page.getLayoutMetrics",
    "hold",
    "Emulation.setDeviceMetricsOverride",
    "Page.getLayoutMetrics",
    "Page.captureScreenshot",
    "Page.captureScreenshot",
    "Emulation.clearDeviceMetricsOverride",
    "release",
  ]);
});

test("a pane as wide as a desktop never holds the view: its page never changes size", async () => {
  const { tab, calls } = layoutTab(1600);
  const { hold, held } = recordedHold(calls);

  await wideScreenshot(tab, { format: "png" }, { settle: async () => {}, hold });
  await wideScreenshot(
    tab,
    { format: "png", captureBeyondViewport: true },
    { settle: async () => {}, hold, decodePng: onePixel },
  );

  expect(held).toEqual([]);
});

test("a hold that never answers costs the shot at most NATIVE_HOLD_WAIT_MS", async () => {
  const { tab, calls } = layoutTab(620);
  const { hold } = recordedHold(calls, "never");
  const started = performance.now();

  await wideScreenshot(tab, { format: "png" }, { settle: async () => {}, hold });

  const waited = performance.now() - started;

  expect(waited).toBeGreaterThanOrEqual(NATIVE_HOLD_WAIT_MS - 5);
  expect(waited).toBeLessThan(NATIVE_HOLD_WAIT_MS + 500);
  expect(calls.map((call) => call.method)).toContain("Emulation.clearDeviceMetricsOverride");
});

test("a hold that answers after the shot is released as soon as it answers", async () => {
  const { tab, calls } = layoutTab(620);
  let answer: ((release: () => void) => void) | undefined;

  const hold = () => new Promise<() => void>((resolve) => (answer = resolve));

  await wideScreenshot(tab, { format: "png" }, { settle: async () => {}, hold });
  answer?.(() => void calls.push({ method: "release", params: undefined }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(calls.at(-1)?.method).toBe("release");
});

test("the agent's screenshots over CDP hold the tab's view through the connection's hold", async () => {
  const { tab, calls } = layoutTab(620);
  const { hold, held } = recordedHold(calls);

  const tabs: BrowserTabs = {
    list: () => [tab],
    create: async () => tab,
    close() {},
    activate() {},
    onChange: () => () => undefined,
  };

  const received: CdpParams[] = [];

  const connection = cdpConnection(
    tabs,
    (line) => received.push(JSON.parse(line)),
    {
      product: "Chrome/140.0.0.0",
      userAgent: "Mozilla/5.0",
    },
    { hold },
  );

  await connection.message(
    JSON.stringify({ id: 1, method: "Target.attachToTarget", params: { targetId: "TAB1" } }),
  );

  const sessionId = String(
    Object(received.find((each) => each["id"] === 1)?.["result"])["sessionId"],
  );

  await connection.message(
    JSON.stringify({
      id: 2,
      method: "Page.captureScreenshot",
      params: { format: "png" },
      sessionId,
    }),
  );

  expect(held).toEqual(["TAB1"]);
  expect(received.find((each) => each["id"] === 2)).toMatchObject({ result: { data: "png" } });
});
