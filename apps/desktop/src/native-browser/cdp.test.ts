import { expect, test } from "bun:test";
import { cdpConnection, type BrowserTab, type BrowserTabs, type CdpParams } from "./cdp.ts";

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

function connect(userHasControl = () => false) {
  const memory = memoryTabs();
  const received: CdpParams[] = [];

  const connection = cdpConnection(
    memory.value,
    (line) => received.push(JSON.parse(line)),
    {
      product: "Chrome/140.0.0.0",
      userAgent: "Mozilla/5.0",
    },
    userHasControl,
  );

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

test("while the person has control, the agent can set a session up but not touch the page", async () => {
  let user = true;
  const { call } = connect(() => user);
  await call({ id: 1, method: "Target.getTargets" });

  const attached = await call({
    id: 2,
    method: "Target.attachToTarget",
    params: { targetId: "TAB1" },
  });

  const sessionId = String(Object(attached?.["result"])["sessionId"]);

  // A driver reconnecting meanwhile still connects: setup touches no page.
  expect(await call({ id: 7, method: "Page.enable", sessionId })).toMatchObject({
    result: { echoed: "Page.enable" },
  });

  const refused = ["Accessibility.getFullAXTree", "Input.dispatchMouseEvent"];

  expect(
    await Promise.all(refused.map((method, index) => call({ id: 30 + index, method, sessionId }))),
  ).toMatchObject(
    refused.map(() => ({ error: { message: expect.stringContaining("The user has control") } })),
  );
  expect(
    await call({ id: 5, method: "Target.createTarget", params: { url: "https://x.example" } }),
  ).toMatchObject({
    error: { message: expect.stringContaining("The user has control") },
  });

  user = false;
  expect(await call({ id: 6, method: "Input.dispatchMouseEvent", sessionId })).toMatchObject({
    result: { echoed: "Input.dispatchMouseEvent" },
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
