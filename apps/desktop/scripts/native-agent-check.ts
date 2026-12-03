/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- a verification script: agent-browser steps run one after another, and results print untyped. */
/**
 * Real agent-browser driving a real Electron webview through the app's native browser modules
 * (ADR 0049, ADR 0050), across page changes the way a sign-in makes them. `native-agent-host.ts`
 * runs in Electron; this bridges agent-browser's CDP WebSocket to it.
 *
 *   bun scripts/native-agent-check.ts          # EAGER=1 for the debugger before ADR 0050
 */
import { connect, type Socket } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = mkdtempSync(join(tmpdir(), "native-agent-check-"));

const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "native-agent-host.ts")],
  target: "node",
  format: "cjs",
  external: ["electron"],
  outdir: out,
});

if (!built.success) throw new AggregateError(built.logs, "build failed");

const electron = Bun.spawn(
  [join(import.meta.dir, "../node_modules/.bin/electron"), join(out, "native-agent-host.js")],
  {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  },
);

const events: string[] = [];
let resolvePort: (port: number) => void = () => undefined;
const ready = new Promise<number>((resolve) => (resolvePort = resolve));

void (async () => {
  let buffer = "";

  for await (const chunk of electron.stdout) {
    buffer += new TextDecoder().decode(chunk);
    const lines = buffer.split("\n");

    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (line.startsWith("READY ")) resolvePort(Number(line.slice(6)));
      else if (line.trim()) events.push(line);
    }
  }
})();

const port = await ready;

const server = Bun.serve<{ upstream?: Socket }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, bun) {
    const path = new URL(request.url).pathname;

    if (path.startsWith("/json/version"))
      return Response.json({
        Browser: "Chrome",
        webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/devtools/browser/comp`,
      });

    if (path.startsWith("/json")) return Response.json([]);

    return bun.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 404 });
  },
  websocket: {
    maxPayloadLength: 64 * 1024 * 1024,
    open(ws) {
      const upstream = connect(port, "127.0.0.1");
      let buffer = "";

      upstream.on("data", (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");

        buffer = lines.pop() ?? "";

        for (const line of lines) ws.send(line);
      });
      upstream.on("close", () => ws.close());
      ws.data.upstream = upstream;
    },
    message: (ws, message) => void ws.data.upstream?.write(`${String(message)}\n`),
    close: (ws) => ws.data.upstream?.destroy(),
  },
});

async function ab(...args: string[]) {
  const started = performance.now();

  const child = Bun.spawn(["agent-browser", "--session", "native-agent-check", "--json", ...args], {
    stdout: "pipe",
    stderr: "ignore",
  });

  const timer = setTimeout(() => child.kill(), 30_000);
  const output = await new Response(child.stdout).text();
  const code = await child.exited;

  clearTimeout(timer);

  const parsed = (() => {
    try {
      return JSON.parse(output);
    } catch {
      return { success: false, error: output.slice(0, 200) };
    }
  })();

  return {
    ok: code === 0 && parsed.success !== false,
    ms: Math.round(performance.now() - started),
    data: parsed.data?.result ?? parsed.data?.tabs?.length ?? undefined,
    error: parsed.error ? String(parsed.error).slice(0, 200) : undefined,
  };
}

const steps: Record<string, unknown>[] = [];

async function step(name: string, ...args: string[]) {
  const result = await ab(...args);

  steps.push({ step: name, ...result });

  return result;
}

try {
  await ab("close");
  await step("connect", "connect", `ws://127.0.0.1:${server.port}/devtools/browser/comp`);
  await step("open example.com", "open", "https://example.com/");
  await step("eval", "eval", "location.href");
  // example.com's link goes to iana.org: another site, so another renderer process.
  await step("click cross-site link", "click", "a");
  await Bun.sleep(2000);
  await step("eval after click", "eval", "location.href");
  await step("tab list", "tab", "list");
  // A click whose only effect is in the page: does the event reach it?
  await step(
    "arm click probe",
    "eval",
    "window.__clicks = 0; document.addEventListener('click', () => window.__clicks++, true); document.body.style.minHeight = '600px'; 'armed'",
  );
  await step("click body", "click", "h1");
  await step("clicks received", "eval", "window.__clicks");
  await step("keyboard probe", "eval", "document.title");
  // A Radix dropdown, like the app's org switcher: it opens on pointerdown and closes on focus loss.
  await step(
    "open radix demo",
    "open",
    "https://www.radix-ui.com/primitives/docs/components/dropdown-menu",
  );
  await Bun.sleep(1500);
  await step("click menu trigger", "click", "button[aria-label='Customise options']");
  await Bun.sleep(500);
  await step(
    "menu open",
    "eval",
    "document.querySelectorAll('[role=menu]').length + ' menus, ' + document.querySelectorAll('[role=menuitem]').length + ' items'",
  );
  await step("open app.trycomp.ai", "open", "https://app.trycomp.ai/");
  await Bun.sleep(2000);
  await step("eval after redirect", "eval", "location.href");
  await step("snapshot", "snapshot", "-i");
  await step("tab list again", "tab", "list");
} finally {
  await ab("close");
  console.log(
    JSON.stringify({ eager: Boolean(process.env["EAGER"]), steps, electron: events }, null, 2),
  );
  electron.stdin.write("quit\n");
  server.stop(true);
}

process.exit(0);
