/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- a verification script: it collects untyped results to print. */
/**
 * Drives the native browser's CDP relay (ADR 0049) with the real agent-browser, outside Electron:
 * headless Chrome's page targets stand in for webviews, registered with `createNativeBrowsers`
 * as main registers them, and agent-browser connects to `cdpConnection` as it does in a sandbox.
 *
 *   bun scripts/cdp-relay-check.ts
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cdpConnection, type CdpParams } from "../src/native-browser/cdp.ts";
import { createNativeBrowsers, type TabDriver } from "../src/native-browser/host.ts";
import { lazyDebugger, type PageDebugger } from "../src/native-browser/debugger.ts";

const chromePath =
  process.env["CHROME"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const profile = mkdtempSync(join(tmpdir(), "cdp-relay-check-"));

const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

const browserUrl = await new Promise<string>((resolve) => {
  let text = "";

  chrome.stderr.on("data", (chunk: Buffer) => {
    text += chunk.toString();
    const match = /DevTools listening on (ws:\S+)/.exec(text);

    if (match?.[1]) resolve(match[1]);
  });
});

/** One flat CDP connection to the real browser. */
const upstream = new WebSocket(browserUrl);

await new Promise((resolve) => upstream.addEventListener("open", resolve, { once: true }));

let nextId = 0;
const pending = new Map<number, (message: CdpParams) => void>();
const events = new Set<(message: CdpParams) => void>();

upstream.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));

  if (message.id && pending.has(message.id)) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  } else for (const listener of events) listener(message);
});

function call(method: string, params: CdpParams = {}, sessionId?: string): Promise<CdpParams> {
  const id = ++nextId;

  upstream.send(JSON.stringify({ id, method, params, sessionId }));

  return new Promise((resolve, reject) =>
    pending.set(id, (message) =>
      message["error"]
        ? reject(new Error(JSON.stringify(message["error"])))
        : resolve(Object(message["result"])),
    ),
  );
}

/** Every command that reached a page, and how often a page's debugger attached and detached. */
const pageLog: string[] = [];

/**
 * A page target as a webview's debugger, attached and detached as Electron's is: what
 * `debuggerDriver` gives main, through the same `lazyDebugger`.
 */
async function pageDriver(targetId: string): Promise<TabDriver> {
  let attached: Promise<string> | undefined;
  let session = "";

  const cdp: PageDebugger = {
    isAttached: () => attached !== undefined,
    attach() {
      pageLog.push("attach");
      attached = call("Target.attachToTarget", { targetId, flatten: true }).then(
        ({ sessionId }) => (session = String(sessionId)),
      );
    },
    detach() {
      pageLog.push("detach");
      const detaching = attached;

      attached = undefined;
      void detaching?.then((sessionId) => call("Target.detachFromTarget", { sessionId }));
    },
    async sendCommand(method, params) {
      if (!attached) throw new Error("Not attached");
      pageLog.push(method);

      return call(method, params ?? {}, await attached);
    },
  };

  const page = lazyDebugger(cdp);
  const info = async () => Object(await call("Target.getTargetInfo", { targetId }))["targetInfo"];
  let current = await info();

  events.add((message) => {
    if (message["method"] === "Target.targetInfoChanged") {
      const changed = Object(message["params"])["targetInfo"];

      if (changed.targetId === targetId) current = changed;
    }
  });

  return {
    url: () => current.url,
    title: () => current.title,
    send: async (method, params) => Object(await page.send(method, params ?? {})),
    onEvent(listener) {
      const handler = (message: CdpParams) => {
        if (session && message["sessionId"] === session)
          listener(String(message["method"]), Object(message["params"]));
      };

      events.add(handler);

      return () => events.delete(handler);
    },
    release: () => page.release(),
  };
}

await call("Target.setDiscoverTargets", { discover: true });

const chat = "chat:session";
let webContentsIds = 0;

const browsers = createNativeBrowsers({
  // The web app mounts a webview for each new tab; here Chrome opens a target and it registers.
  publish(key, state) {
    for (const tab of state?.tabs ?? [])
      if (!registered.has(tab.id)) {
        registered.add(tab.id);
        void call("Target.createTarget", { url: tab.url || "about:blank" })
          .then(({ targetId }) => pageDriver(String(targetId)))
          .then((driver) => browsers.register(key, tab.id, driver));
      }
  },
  newId: () => `${++webContentsIds}`.padStart(32, "A"),
});

const registered = new Set<string>();

browsers.ensure(chat, "persist:comp-browser-0123456789abcdef");

const server = Bun.serve<{ connection?: ReturnType<typeof cdpConnection> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, bun) {
    const path = new URL(request.url).pathname;

    if (process.env["TRACE"]) console.error("HTTP", request.method, path);

    if (path.startsWith("/json/version"))
      return Response.json({
        Browser: "Chrome/check",
        webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/devtools/browser/comp`,
      });

    if (path.startsWith("/json")) return Response.json([]);

    return bun.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 404 });
  },
  websocket: {
    maxPayloadLength: 64 * 1024 * 1024,
    open(socket) {
      if (process.env["TRACE"]) console.error("WS open");
      socket.data.connection = cdpConnection(
        browsers.tabs(chat),
        (line) => {
          if (process.env["TRACE"]) console.error("<", line.slice(0, 160));
          socket.send(line);
        },
        { product: "Chrome/check", userAgent: "Mozilla/5.0" },
        () => browsers.userHasControl(chat),
      );
    },
    message: (socket, message) => {
      if (process.env["TRACE"]) console.error(">", String(message).slice(0, 200));
      void socket.data.connection?.message(String(message));
    },
    close: (socket, code) => {
      if (process.env["TRACE"]) console.error("WS close", code);
      socket.data.connection?.close();
    },
  },
});

/** One agent-browser command, run without blocking this process's CDP server. */
async function ab(...args: string[]) {
  const started = performance.now();

  const child = Bun.spawn(["agent-browser", "--session", "cdp-relay-check", "--json", ...args], {
    stdout: "pipe",
    stderr: "ignore",
  });

  const timer = setTimeout(() => child.kill(), 30_000);
  const output = await new Response(child.stdout).text();
  const code = await child.exited;

  clearTimeout(timer);

  if (code !== 0) console.error(args.join(" "), "→", output.slice(0, 400));

  return { ok: code === 0, ms: Math.round(performance.now() - started), output };
}

// agent-browser doesn't snapshot data: pages, so the test page is served.
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    const cross = process.env["CROSS_SITE"] ?? "https://example.com/";

    const body =
      path === "/second"
        ? "<title>Second</title>Second"
        : path === "/links"
          ? `<title>Links</title><a href="${cross}">Sign in</a>`
          : path === "/redirect"
            ? `<title>Redirect</title><script>setTimeout(() => { location.href = "https://example.com/" }, 300)</script>`
            : "<title>Check</title><button onclick=\"this.textContent='clicked'\">Go</button><input>";

    return new Response(body, { headers: { "content-type": "text/html" } });
  },
});

const page = `http://127.0.0.1:${site.port}/`;
const results: Record<string, unknown> = {};

try {
  await ab("close");
  results["connect"] = (
    await ab("connect", `ws://127.0.0.1:${server.port}/devtools/browser/comp`)
  ).ok;
  results["open"] = (await ab("open", page)).ok;

  const snapshot = await ab("snapshot", "-i");
  results["snapshot"] = snapshot.ok && snapshot.output.includes("Go");

  if (!results["snapshot"]) console.error("snapshot →", snapshot.output.slice(0, 600));

  const click = await ab("click", "@e1");
  const text = await ab("get", "text", "@e1");
  results["click"] = { ok: click.ok, ms: click.ms, text: JSON.parse(text.output).data?.text };

  const fill = await ab("fill", "@e2", "hello");
  results["fill"] = fill.ok;

  results["tabs"] = browsers
    .snapshot(chat)
    ?.tabs.map((tab) => ({ title: tab.title, agent: tab.agent }));

  results["runtimeEnableReachedPage"] = pageLog.includes("Runtime.enable");

  browsers.setOwner(chat, "user");
  const detached = pageLog.at(-1) === "detach";
  const refused = await ab("click", "@e1");
  const snapshotRefused = await ab("snapshot", "-i");
  results["whileUserHasControl"] = {
    detached,
    click: refused.output.match(/user has control/i)?.[0] ?? refused.ok,
    snapshot: snapshotRefused.output.match(/user has control/i)?.[0] ?? snapshotRefused.ok,
    pageUntouched: pageLog.at(-1) === "detach",
  };

  browsers.setOwner(chat, "agent");
  const handBack = pageLog.length;
  results["clickAfterHandBack"] = (await ab("click", "@e1")).ok;
  results["reattachedWith"] = pageLog.slice(handBack, handBack + 6);

  // Across sites, as a sign-in does: the page's renderer process changes.
  if (process.env["CROSS_SITE"]) {
    const first = await ab("open", "https://example.com/");
    const second = await ab("open", process.env["CROSS_SITE"]);
    const listed = await ab("tab", "list");
    const after = await ab("snapshot", "-i");

    // The page itself navigates: a link click, then a script redirect, as sign-ins do.
    await ab("open", `${page}links`);
    const clicked = await ab("click", "a");
    const afterClick = await ab("eval", "location.href");
    await ab("open", `${page}redirect`);
    await Bun.sleep(1500);
    const afterRedirect = await ab("eval", "location.href");
    const listedAfter = await ab("tab", "list");

    results["crossSite"] = {
      first: first.ok,
      second: { ok: second.ok, ms: second.ms },
      tabList: listed.ok,
      snapshot: after.ok,
      linkClick: { ok: clicked.ok, ms: clicked.ms },
      evalAfterClick: {
        ok: afterClick.ok,
        ms: afterClick.ms,
        out: afterClick.output.slice(0, 120),
      },
      evalAfterRedirect: {
        ok: afterRedirect.ok,
        ms: afterRedirect.ms,
        out: afterRedirect.output.slice(0, 120),
      },
      tabListAfter: { ok: listedAfter.ok, ms: listedAfter.ms },
    };
  }

  results["screenshot"] = (await ab("screenshot", join(profile, "shot.png"))).ok;
  results["newTab"] = (await ab("tab", "new", `${page}second`)).ok;
  results["tabsAfter"] = browsers.snapshot(chat)?.tabs.length;
} finally {
  await ab("close");
  server.stop(true);
  site.stop(true);
  upstream.close();
  chrome.kill();
  rmSync(profile, { recursive: true, force: true });
}

console.log(JSON.stringify(results, null, 2));

process.exit(0);
