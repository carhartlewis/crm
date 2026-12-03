import { expect, test } from "bun:test";
import type { NativeChat } from "@comp/core/desktop";
import { createNativeBrowsers, type TabDriver } from "./host.ts";

const partition = "persist:comp-browser-0123456789abcdef";

function setup() {
  const published: { chat: string; state: NativeChat | null }[] = [];
  const timers: (() => void)[] = [];
  let next = 0;

  const browsers = createNativeBrowsers({
    publish: (chat, state) => published.push({ chat, state }),
    newId: () => `T${++next}`,
    setTimer: (run) => timers.push(run),
  });

  return { browsers, published, timers };
}

const driver = (url: string, sent: string[] = []): TabDriver => ({
  url: () => url,
  title: () => "Example",
  send: async (method) => {
    sent.push(method);

    return {};
  },
  onEvent: () => () => undefined,
});

test("the agent's new tab resolves once the web app registers it, and becomes the agent's", async () => {
  const { browsers, published } = setup();
  browsers.ensure("c:s", partition);

  const created = browsers.tabs("c:s").create("https://a.example");
  await Bun.sleep(0);

  // The web app sees the tab and mounts its webview.
  expect(published.at(-1)?.state?.tabs).toEqual([
    { id: "T1", url: "https://a.example", title: "", agent: false },
  ]);
  browsers.register("c:s", "T1", driver("https://a.example"));

  const tab = await created;
  expect(tab.id).toBe("T1");
  expect(browsers.snapshot("c:s")?.tabs[0]).toMatchObject({ agent: true, title: "Example" });
});

test("a tab that never registers fails and closes", async () => {
  const { browsers, timers } = setup();
  browsers.ensure("c:s", partition);

  const opened = browsers.open("c:s", "https://a.example");
  timers[0]?.();

  expect(opened).rejects.toThrow("couldn't open the tab");
  expect(browsers.snapshot("c:s")?.tabs).toEqual([]);
});

test("acting on a tab moves the agent there; reading doesn't", async () => {
  const { browsers } = setup();
  browsers.ensure("c:s", partition);
  const first = browsers.open("c:s", "https://a.example");
  browsers.register("c:s", "T1", driver("https://a.example"));
  await first;
  const second = browsers.open("c:s", "https://b.example");
  browsers.register("c:s", "T2", driver("https://b.example"));
  await second;

  const [, b] = browsers.tabs("c:s").list();
  await b?.send("Accessibility.getFullAXTree", undefined);
  expect(browsers.snapshot("c:s")?.tabs.map((tab) => tab.agent)).toEqual([false, false]);

  await b?.send("Input.dispatchMouseEvent", {});
  expect(browsers.snapshot("c:s")?.tabs.map((tab) => tab.agent)).toEqual([false, true]);
});

test("a chat's browser stays in its member's partition", () => {
  const { browsers } = setup();
  browsers.ensure("c:s", partition);

  expect(() => browsers.ensure("c:s", "persist:comp-browser-fedcba9876543210")).toThrow(
    "another member",
  );
});

test("closing a tab tells the agent's connection, and owner tracks control", async () => {
  const { browsers } = setup();
  browsers.ensure("c:s", partition);
  const opened = browsers.open("c:s", "https://a.example");
  browsers.register("c:s", "T1", driver("https://a.example"));
  await opened;

  const changes: string[] = [];
  browsers.tabs("c:s").onChange((change, tab) => changes.push(`${change} ${tab.id}`));
  browsers.close("c:s", "T1");
  expect(changes).toEqual(["destroyed T1"]);

  expect(browsers.userHasControl("c:s")).toBe(false);
  browsers.setOwner("c:s", "user");
  expect(browsers.userHasControl("c:s")).toBe(true);
});

test("the person taking control detaches the agent's debugger from every tab", async () => {
  const { browsers } = setup();
  browsers.ensure("c:s", partition);
  const released: string[] = [];

  const opened = ["https://a.example", "https://b.example"].map((url, index) => {
    const tab = browsers.open("c:s", url);

    browsers.register("c:s", `T${index + 1}`, {
      ...driver(url),
      release: () => released.push(url),
    });

    return tab;
  });

  await Promise.all(opened);

  browsers.setOwner("c:s", "agent");
  expect(released).toEqual([]);
  browsers.setOwner("c:s", "user");
  expect(released).toEqual(["https://a.example", "https://b.example"]);
});
