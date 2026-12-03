/* oxlint-disable anti-slop/no-unsafe-dictionary-type, eslint/no-await-in-loop -- a verification script: it collects untyped results to print, and runs one browser command at a time on purpose. */
/**
 * End-to-end check of the desktop's native browser (ADR 0049), in one machine with the real
 * pieces: agent-browser → the worker's loopback CDP endpoint (`startNativeCdp`) → the sandbox relay
 * proxy (`startRelayProxy`) → the agent's relay routes (here a memory store with the same
 * `waitForDown`) → the desktop relay (`startBrowserRelay`, in Electron) → `connectNativeStream` →
 * `cdpConnection` → a hardened `<webview>`'s debugger. Pages load from the internet through the
 * desktop's network guard. Prints timings for ticket 12 of browser-viewer-performance.
 *
 *   cd apps/agent && bun scripts/native-e2e.ts [--agent-browser <binary>]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { relayDown, relayUp } from "@comp/core/browser-relay";
import { createMemoryRelayStore } from "../shared/browser/relay-memory.ts";
import { waitForDown, type RelaySide } from "../shared/browser/relay.ts";
import { startNativeCdp, startRelayProxy } from "../shared/browser/relay-proxy.ts";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { "agent-browser": { type: "string", default: "agent-browser" } },
});

const work = mkdtempSync(join(tmpdir(), "native-e2e-"));
const session = "wrun_native_e2e";
const { store } = createMemoryRelayStore();
const results: Record<string, unknown> = {};
let desktop: { lease: string; native: boolean } | undefined;

// The agent's relay routes, as `channels/browser.ts` serves them, without auth.
const agent = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(request) {
    const [, side, path] = new URL(request.url).pathname.split("/");

    if ((side !== "desktop" && side !== "sandbox") || (path !== "up" && path !== "down"))
      return new Response(null, { status: 404 });

    const relaySide: RelaySide = side;
    const body = await request.json();

    if (path === "up")
      return Response.json(await store.up(session, relaySide, relayUp.parse(body)));

    const packet = relayDown.parse(body);

    if (side === "desktop") desktop ??= { lease: packet.lease, native: packet.native === true };

    return Response.json(
      packet.hello
        ? await store.down(session, relaySide, packet)
        : await waitForDown(store, session, relaySide, packet, request.signal),
    );
  },
});

// Electron, running the desktop's own relay and native browser modules.
const host = join(work, "native-host.cjs");

const build = await Bun.build({
  entrypoints: [new URL("../../desktop/scripts/native-host.ts", import.meta.url).pathname],
  target: "node",
  format: "cjs",
  external: ["electron"],
});

const [output] = build.outputs;

if (!build.success || !output) throw new Error(`Harness build failed: ${build.logs.join("\n")}`);

await Bun.write(host, output);

const env = { ...process.env, COMP_HARNESS_RELAY: `http://127.0.0.1:${agent.port}/desktop` };

delete env["ELECTRON_RUN_AS_NODE"];

const electron = Bun.spawn(
  [new URL("../../desktop/node_modules/.bin/electron", import.meta.url).pathname, host],
  { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" },
);

const lines: string[] = [];
const waiters: { kind: string; resolve: (value: string) => void }[] = [];

void (async () => {
  const decoder = new TextDecoder();
  let buffered = "";

  for await (const chunk of electron.stdout) {
    buffered += decoder.decode(chunk);

    let end = buffered.indexOf("\n");

    while (end !== -1) {
      const line = buffered.slice(0, end);

      buffered = buffered.slice(end + 1);
      lines.push(line);

      for (const waiter of waiters.splice(0))
        if (line.startsWith(`${waiter.kind} `)) waiter.resolve(line.slice(waiter.kind.length + 1));
        else waiters.push(waiter);

      end = buffered.indexOf("\n");
    }
  }
})();

function next(kind: string, ms = 30_000) {
  const found = lines.find((line) => line.startsWith(`${kind} `));

  if (found) return Promise.resolve(found.slice(kind.length + 1));

  return Promise.race([
    new Promise<string>((resolve) => waiters.push({ kind, resolve })),
    Bun.sleep(ms).then(() => {
      throw new Error(`Electron sent no ${kind}: ${lines.join("\n")}`);
    }),
  ]);
}

/** One agent-browser command, as the worker runs them, with its wall time. */
async function ab(...args: string[]) {
  const started = performance.now();

  const child = Bun.spawn([values["agent-browser"], "--session", "native-e2e", "--json", ...args], {
    stdout: "pipe",
    stderr: "ignore",
  });

  const timer = setTimeout(() => child.kill(), 30_000);
  const text = await new Response(child.stdout).text();
  const code = await child.exited;

  clearTimeout(timer);

  return { ok: code === 0, ms: Math.round(performance.now() - started), text };
}

const data = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 300) };
  }
};

const median = (samples: number[]) =>
  samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)] ?? Number.NaN;

let proxy: Awaited<ReturnType<typeof startRelayProxy>> | undefined;
let cdp: ReturnType<typeof startNativeCdp> | undefined;

try {
  results["electron"] = JSON.parse(await next("READY"));
  results["desktopSaysNative"] = desktop?.native;

  if (!desktop) throw new Error("The desktop never reached the relay");

  // The worker's side: its relay proxy on the desktop's lease, and the loopback CDP endpoint.
  proxy = await startRelayProxy(
    `http://127.0.0.1:${agent.port}/sandbox`,
    "token",
    desktop.lease,
    fetch,
    null,
  );

  for (let tries = 0; tries < 100 && !proxy.connected(); tries++) await Bun.sleep(50);

  cdp = startNativeCdp(proxy);

  const control = await proxy.openStream("native-cdp.comp.invalid", 9223);
  const setOwner = (owner: "user" | "agent") => control.write(`${JSON.stringify({ owner })}\n`);

  await ab("close");

  const connect = await ab("connect", cdp.url);

  results["connect"] = { ok: connect.ok, ms: connect.ms };

  // Without the desktop, agent-browser launches a browser of its own: nothing after would count.
  if (!connect.ok) throw new Error(`connect failed: ${connect.text.slice(0, 300)}`);

  const open = await ab("open", "https://example.com/");

  results["open"] = { ok: open.ok, ms: open.ms, title: data(open.text).data?.title };

  // A page with a button and a field, written into the public page through Runtime.evaluate.
  await ab(
    "eval",
    "document.body.innerHTML = '<button onclick=\"this.textContent=`clicked`\">Go</button><input aria-label=Name>'; 1",
  );

  const snapshot = await ab("snapshot", "-i");

  results["snapshot"] = {
    ok: snapshot.ok,
    ms: snapshot.ms,
    tree: data(snapshot.text).data?.snapshot,
  };

  const click = await ab("click", "@e1");
  const text = await ab("get", "text", "@e1");

  results["click"] = { ok: click.ok, ms: click.ms, buttonText: data(text.text).data?.text };

  const fill = await ab("fill", "@e2", "hello");
  const value = await ab("eval", "document.querySelector('input').value");

  results["fill"] = { ok: fill.ok, value: data(value.text).data?.result };

  setOwner("user");
  await Bun.sleep(300);

  const refused = await ab("click", "@e1");

  results["clickWhileUserHasControl"] = {
    ok: refused.ok,
    error: data(refused.text).error,
  };

  const read = await ab("snapshot", "-i");

  results["snapshotWhileUserHasControl"] = read.ok;

  setOwner("agent");
  await Bun.sleep(300);
  results["clickAfterHandBack"] = (await ab("click", "@e1")).ok;

  const rounds: number[] = [];

  for (let index = 0; index < 10; index++) rounds.push((await ab("click", "@e1")).ms);

  results["agentClickRoundTripMs"] = { median: median(rounds), all: rounds };

  const shot = await ab("screenshot", join(work, "shot.png"));

  results["screenshot"] = {
    ok: shot.ok,
    ms: shot.ms,
    bytes: Bun.file(join(work, "shot.png")).size,
  };

  const tab = await ab("tab", "new", "https://example.org/");

  results["newTab"] = { ok: tab.ok, ms: tab.ms };
  results["tabList"] = data((await ab("tab", "list")).text).data?.tabs?.map(
    (each: { url: string; active: boolean }) => `${each.active ? "*" : " "} ${each.url}`,
  );

  // A private address through the guard, as the agent would try it.
  const local = await ab("open", `http://127.0.0.1:${agent.port}/`);

  results["openLoopback"] = { ok: local.ok, error: data(local.text).error };

  electron.stdin.write("proxy\n");
  results["proxy"] = JSON.parse(await next("PROXY"));
  results["ownerLines"] = lines.filter((line) => line.startsWith("OWNER"));
  results["connectOutput"] = connect.text.slice(0, 300);
  electron.stdin.write("measure\n");
  results["desktop"] = JSON.parse(await next("RESULT"));
} catch (error) {
  results["error"] = String(error);
  results["electronLines"] = lines.slice(-20);
} finally {
  await ab("close");
  electron.stdin.write("quit\n");
  await Promise.race([electron.exited, Bun.sleep(3000)]);
  electron.kill();
  cdp?.close();
  proxy?.close();
  agent.stop(true);
  rmSync(work, { recursive: true, force: true });
}

console.log(JSON.stringify(results, null, 2));

process.exit(0);
