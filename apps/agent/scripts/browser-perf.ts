/* oxlint-disable anti-slop/no-object-parameters, anti-slop/no-runtime-typeof, anti-slop/no-unknown-returns, anti-slop/no-known-value-widening, anti-slop/no-unsafe-dictionary-type, eslint/no-await-in-loop -- a measurement tool: it reads untyped frames and JSON off the wire, and measures one step at a time on purpose. */
/*
 * Measures the Browser pane's path end to end (spec: .scratch/browser-viewer-performance, 01):
 * click-to-paint, frames per second, tab switching and Redis load. It runs the real worker in a
 * sandbox-image container against the local agent (`turbo dev`), with a throwaway registration,
 * and drives the agent's viewer routes as the pane does.
 *
 *   docker run -d --name comp-browser-probe --add-host host.docker.internal:host-gateway \
 *     --entrypoint sleep <eve-sandbox-template image> 3600
 *   bun --env-file=.env scripts/browser-perf.ts [--container comp-browser-probe] [--transport ws|sse]
 *
 * The transport is what the pane uses: `ws` is the view socket (ADR 0047), `sse` the old stream.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { createClient } from "redis";
import { registerBrowser, sendBrowserCommand } from "../shared/browser/broker.ts";

const { values } = parseArgs({
  options: {
    container: { type: "string", default: "comp-browser-probe" },
    transport: { type: "string", default: "ws" },
    agent: { type: "string", default: "http://127.0.0.1:2000" },
  },
});

const container = values.container;
const agent = values.agent;
const secret = process.env["AGENT_PROXY_SECRET"] ?? "";
const session = `wrun_perf${Date.now()}`;
const user = "usr_perf";
const workspace = "wsp_perf";

const callerHeaders = {
  authorization: `Bearer ${secret}`,
  "x-comp-user-id": user,
  "x-comp-workspace-id": workspace,
};

/** Test pages: a still page whose colour flips on click, a second tab, and an animation. */
const site = Bun.serve({
  port: 0,
  hostname: "0.0.0.0",
  fetch(request) {
    const path = new URL(request.url).pathname;
    const style = "margin:0;height:100vh;font:48px system-ui";

    const body =
      path === "/b"
        ? `<body style="${style};background:#2563eb" onclick="document.body.style.background = document.body.style.background === 'rgb(234, 88, 12)' ? '#2563eb' : '#ea580c'">Tab B</body>`
        : path === "/animate"
          ? `<body style="${style}"><div style="width:300px;height:300px;background:#16a34a;animation:s 1s linear infinite"></div><style>@keyframes s{to{transform:rotate(360deg)}}</style></body>`
          : `<body style="${style};background:#e5e7eb" onclick="document.body.style.background = document.body.style.background === 'rgb(220, 38, 38)' ? '#e5e7eb' : '#dc2626'">Tab A</body>`;

    return new Response(`<!doctype html><title>${path}</title>${body}`, {
      headers: { "content-type": "text/html" },
    });
  },
});

const page = (path: string) => `http://host.docker.internal:${site.port}${path}`;

/** A transport delivers frames (as a digest) and sends pane actions. */
interface Transport {
  frames: { at: number; digest: string; tab: string | undefined }[];
  pointers: { at: number; phase: string; x: number; y: number }[];
  tabs: () => { id: string; active: boolean; url: string; agent?: boolean }[];
  /** A click as the pane sends it: input on the view socket, or the old action route. */
  click(x: number, y: number): Promise<number>;
  close(): void;
}

const digest = (bytes: Uint8Array | string) =>
  createHash("sha1").update(bytes).digest("hex").slice(0, 12);

async function action(body: object) {
  const started = performance.now();

  const response = await fetch(`${agent}/eve/v1/browser/${session}/action`, {
    method: "POST",
    headers: { ...callerHeaders, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) throw new Error(`action ${JSON.stringify(body)}: ${await response.text()}`);

  return performance.now() - started;
}

async function sseTransport(): Promise<Transport> {
  const frames: Transport["frames"] = [];
  let tabs: ReturnType<Transport["tabs"]> = [];
  const abort = new AbortController();

  void (async () => {
    while (!abort.signal.aborted) {
      const response = await fetch(`${agent}/eve/v1/browser/${session}/stream`, {
        headers: callerHeaders,
        signal: abort.signal,
      }).catch(() => null);

      if (!response?.body) {
        await Bun.sleep(300);
        continue;
      }

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";

      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: "", done: true }));

        if (done) break;

        buffer += value;
        let index = buffer.indexOf("\n\n");

        while (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          index = buffer.indexOf("\n\n");

          if (!line.startsWith("data: ")) continue;

          const view = JSON.parse(line.slice(6));
          tabs = view.tabs ?? [];

          if (view.image && frames.at(-1)?.digest !== digest(view.image))
            frames.push({
              at: performance.now(),
              digest: digest(view.image),
              tab: tabs.find((tab) => tab.active)?.id,
            });
        }
      }
    }
  })();

  return {
    frames,
    pointers: [],
    tabs: () => tabs,
    click: (x, y) => action({ type: "click", x, y }),
    close: () => abort.abort(),
  };
}

async function wsTransport(): Promise<Transport> {
  const frames: Transport["frames"] = [];
  const pointers: Transport["pointers"] = [];
  let tabs: ReturnType<Transport["tabs"]> = [];
  const url = new URL(`/eve/v1/browser/${session}/view/ws`, agent);
  url.protocol = "ws:";

  const socket: WebSocket = Reflect.construct(WebSocket, [url.href, { headers: callerHeaders }]);
  socket.binaryType = "arraybuffer";

  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      const message = JSON.parse(event.data);

      if (message.t === "state") tabs = message.state.tabs ?? [];

      if (message.t === "pointer") pointers.push({ at: performance.now(), ...message.pointer });

      return;
    }

    const bytes = new Uint8Array(event.data);
    const headerLength = new DataView(bytes.buffer).getUint32(0);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
    const jpeg = bytes.subarray(4 + headerLength);
    socket.send(JSON.stringify({ t: "ack", seq: header.seq }));

    if (frames.at(-1)?.digest !== digest(jpeg))
      frames.push({ at: performance.now(), digest: digest(jpeg), tab: header.tab });
  });

  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));

  const input = (value: object) => socket.send(JSON.stringify({ t: "input", input: value }));

  return {
    frames,
    pointers,
    tabs: () => tabs,
    async click(x, y) {
      const started = performance.now();
      input({ type: "mouse", event: "pressed", x, y, button: "left", clickCount: 1 });
      input({ type: "mouse", event: "released", x, y, button: "left", clickCount: 1 });

      return performance.now() - started;
    },
    close: () => socket.close(),
  };
}

async function until(check: () => boolean, ms = 15000) {
  const deadline = performance.now() + ms;

  while (!check() && performance.now() < deadline) await Bun.sleep(5);

  return check();
}

/** The time from `run` until a frame that differs from the last one before it. */
async function toPaint(transport: Transport, run: () => Promise<unknown>) {
  await Bun.sleep(400);
  const before = transport.frames.length;
  const started = performance.now();
  await run();
  const painted = await until(() => transport.frames.length > before, 5000);

  return painted ? Math.round((transport.frames[before]?.at ?? 0) - started) : Number.NaN;
}

const median = (samples: number[]) => {
  const sorted = samples.filter(Number.isFinite).toSorted((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const redis = createClient({ url: process.env["REDIS_URL"] ?? "redis://localhost:56379" });

await redis.connect();

const registration = await registerBrowser(session, user, workspace);
const sessionName = `perf${Date.now()}`;

const environment = {
  COMP_BROWSER_ENDPOINT: `http://host.docker.internal:2000/eve/v1/browser-bridge/${session}`,
  COMP_BROWSER_STREAM_ENDPOINT: `http://host.docker.internal:2000/eve/v1/browser-stream/${session}`,
  COMP_BROWSER_TOKEN: registration.token,
  COMP_BROWSER_SESSION: sessionName,
  AGENT_BROWSER_SCREENSHOT_FORMAT: "jpeg",
  AGENT_BROWSER_SCREENSHOT_QUALITY: "55",
  AGENT_BROWSER_PROFILE: `/tmp/${sessionName}-profile`,
};

const worker = spawn(
  "docker",
  [
    "exec",
    ...Object.entries(environment).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
    container,
    "bash",
    "-lc",
    "cd /workspace/browser && exec bun worker.ts",
  ],
  { stdio: ["ignore", "inherit", "inherit"] },
);

const transport = values.transport === "sse" ? await sseTransport() : await wsTransport();
const results: Record<string, unknown> = { transport: values.transport };

try {
  if (!(await until(() => transport.tabs().length > 0, 60000)))
    throw new Error("The worker never connected");

  // The first tab is the agent's: take control, as a person would to use it.
  await action({ type: "control", owner: "user" });
  await action({ type: "resize", width: 1024, height: 700, scale: 1 });
  await action({ type: "navigate", url: page("/") });
  await until(() => transport.tabs().some((tab) => tab.url.endsWith("/")), 15000);
  await Bun.sleep(1500);

  const clicks: number[] = [];
  const roundTrips: number[] = [];

  for (let index = 0; index < 8; index++) {
    clicks.push(
      await toPaint(transport, async () => {
        roundTrips.push(await transport.click(300, 300));
      }),
    );
  }

  results["clickToPaintMs"] = { median: median(clicks), all: clicks };
  results["actionRoundTripMs"] = Math.round(median(roundTrips));

  await action({ type: "newTab" });
  await until(() => transport.tabs().length >= 2);
  await action({ type: "navigate", url: page("/b") });
  await Bun.sleep(1500);

  const switches: number[] = [];

  for (let index = 0; index < 6; index++) {
    const target = transport.tabs().find((tab) => !tab.active);

    if (!target) break;

    switches.push(await toPaint(transport, () => action({ type: "tab", id: target.id })));
    await until(() => transport.tabs().find((tab) => tab.active)?.id === target.id, 3000);
  }

  results["tabSwitchMs"] = { median: median(switches), all: switches };

  // The agent's cursor: hand control back, let the agent click, and see the pointer first.
  if (values.transport === "ws") {
    // Watch the agent's tab, as the pane does while the agent works.
    const agentTab = transport.tabs().find((tab) => tab.agent);

    if (agentTab && !agentTab.active) await action({ type: "tab", id: agentTab.id });

    await action({ type: "control", owner: "agent" });
    await Bun.sleep(800);
    const before = transport.frames.length;
    const sent = performance.now();
    await sendBrowserCommand(session, { args: ["click", "body"], source: "agent" });
    await Bun.sleep(1000);
    const pointer = transport.pointers.filter((each) => each.at >= sent);
    const painted = transport.frames.slice(before).find((frame) => frame.at >= sent);

    results["agentCursor"] = {
      pointers: pointer.map((each) => `${each.phase} ${Math.round(each.x)},${Math.round(each.y)}`),
      pointerBeforeChangeMs:
        pointer[0] && painted ? Math.round(painted.at - pointer[0].at) : "no change seen",
    };

    await action({ type: "control", owner: "user" });
  }

  await action({ type: "navigate", url: page("/animate") });
  await Bun.sleep(2000);

  const monitor = spawn("docker", ["exec", "comp-redis-1", "redis-cli", "MONITOR"]);
  let commands = 0;

  monitor.stdout.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) if (line.includes(session)) commands++;
  });

  const before = transport.frames.length;
  const started = performance.now();
  await Bun.sleep(5000);
  const seconds = (performance.now() - started) / 1000;
  results["fpsAnimating"] = Number(((transport.frames.length - before) / seconds).toFixed(1));
  results["redisCommandsPerSecondAnimating"] = Number((commands / seconds).toFixed(1));
  monitor.kill();
} catch (error) {
  results["error"] = String(error);
} finally {
  console.log(JSON.stringify(results, null, 2));
  transport.close();
  worker.kill();
  execFileSync("docker", [
    "exec",
    container,
    "bash",
    "-lc",
    `agent-browser --session ${sessionName} close; agent-browser --session ${sessionName}-viewer close; true`,
  ]);
  await redis.del(await redis.keys(`comp:browser:${session}:*`));
  site.stop(true);
  process.exit(0);
}
