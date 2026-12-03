// Runs only inside the Eve sandbox, with its own browser and no Comp AI credentials.
import { NATIVE_CONTROL, startNativeCdp, startRelayProxy } from "./relay-proxy.ts";
import type { Duplex } from "node:stream";
import { z } from "zod";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  AGENT_CURSOR_CLICK_MS,
  AGENT_CURSOR_LEAD_MS,
  STREAM_MAX_FPS,
  boxCentre,
  browserCommand,
  encodeFrame,
  pointerTargets,
  streamInputs,
  workerUpdate,
  type BrowserCommand,
  type BrowserPointer,
  type BrowserState,
  type CommandResult,
  type FrameHeader,
  type ViewerInput,
  type WorkerMessage,
} from "./stream.ts";
import {
  BROWSER_ACTION_FAILED,
  PAGE_SETTLE_MS,
  STILL_LOADING,
  USER_HAS_CONTROL,
  changesPage,
  commandError,
  needsPage,
  pageText,
  readsPage,
  stepReport,
  type StepResult,
} from "./steps.ts";

type Command = BrowserCommand;

const tabSchema = z.object({
  targetId: z.string(),
  title: z.string(),
  url: z.string(),
  active: z.boolean(),
});

type Tab = z.infer<typeof tabSchema>;

const tabResponse = z.object({ data: z.object({ tabs: z.array(tabSchema) }) });
const cdpResponse = z.object({ data: z.object({ cdpUrl: z.string().startsWith("ws://") }) });
const streamStatus = z.object({ data: z.object({ port: z.number().int().min(1).max(65535) }) });

const streamMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("frame"),
    seq: z.number().int().nonnegative(),
    data: z.string().max(3_000_000),
    metadata: z
      .object({ deviceWidth: z.number().positive(), deviceHeight: z.number().positive() })
      .optional(),
  }),
  z.object({ type: z.literal("tabs"), tabs: z.array(tabSchema) }),
]);

const endpoint = process.env["COMP_BROWSER_STREAM_ENDPOINT"] ?? "";
const token = process.env["COMP_BROWSER_TOKEN"] ?? "";
const workerVersion = process.env["COMP_BROWSER_WORKER_VERSION"] ?? "";

if (!endpoint || !token) throw new Error("Browser transport is not configured");

// The agent and the person each drive their own agent-browser session on one Chromium.
// Sessions keep their own active tab, so watching or using a tab never moves the agent.
const agentSession = process.env["COMP_BROWSER_SESSION"] ?? "comp";
const viewerSession = `${agentSession}-viewer`;

const launchOnly = new Set([
  "AGENT_BROWSER_ARGS",
  "AGENT_BROWSER_EXECUTABLE_PATH",
  "AGENT_BROWSER_PROFILE",
  "AGENT_BROWSER_PROXY",
]);

/**
 * The desktop shows this browser natively (ADR 0049): agent-browser drives its webviews over CDP
 * through the relay, the desktop owns the tabs, and nothing streams.
 */
const native = process.env["COMP_BROWSER_NATIVE"] === "1";

let owner: "user" | "agent" = "agent";

/** agent-browser is attached to the desktop's browser (native mode). */
let nativeAttached = false;
let cookiesImported = false;
let viewport: { width: number; height: number } | undefined;
let viewerTabs: Tab[] = [];
let agentTab: string | undefined;
let changed = true;
const results: CommandResult[] = [];

// The pane's last size, applied again when the viewer session reconnects.
let paneSize: string[] | undefined;

/** The last frame from the stream, resent to a pane that starts watching. */
let lastFrame: { header: FrameHeader; jpeg: Uint8Array } | undefined;
let frameAt = 0;
let stillFor = 0;

/** A pane acked a frame recently: someone is watching, so the agent's cursor plays. */
let ackedAt = 0;
let pointerSequence = 0;

/** Agent commands queued or running; the background tab refresh waits for them. */
let agentBusy = 0;

/** A command agent-browser ran and refused, with its reason. */
class CommandFailed extends Error {}

/**
 * Runs one agent-browser command. Its own checks read `--json`; the agent's steps read the plain
 * output, which is shorter and wraps page text in content boundaries.
 */
function run(session: string, args: string[], json = true): Promise<string> {
  const env =
    session === viewerSession
      ? Object.fromEntries(Object.entries(process.env).filter(([name]) => !launchOnly.has(name)))
      : process.env;

  return new Promise((resolve, reject) => {
    const child = spawn(
      "agent-browser",
      ["--session", session, ...(json ? ["--json"] : []), ...args],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );

    let output = "";
    let errors = "";
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 28000);

    child.stdout.on("data", (chunk: Buffer) => {
      if (output.length < 100000) output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errors.length < 4000) errors += chunk.toString();
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new Error("Browser command could not start"));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);

      if (timedOut)
        reject(
          new CommandFailed(
            "The browser took longer than 28 seconds to answer. The page may still be loading: look at it again before retrying.",
          ),
        );
      else if (code !== 0) reject(new CommandFailed(commandError(errors, output)));
      else resolve(output.slice(0, 100000));
    });
  });
}

/**
 * agent-browser keeps a tab's title from when it last read it, so a tab that has navigated can
 * still say `about:blank` or its old address. Name such a tab by its site instead.
 */
function tabTitle(tab: Tab) {
  if (tab.url === "about:blank") return "New tab";

  const title = tab.title.trim();

  if (title && title !== "about:blank" && !tab.url.includes(title)) return title;

  try {
    return new URL(tab.url).hostname.replace(/^www\./, "") || tab.url;
  } catch {
    return tab.url;
  }
}

function viewerTab() {
  return viewerTabs.find((tab) => tab.active)?.targetId;
}

/** The person may use the tab they're on unless it's the agent's and the agent has control. */
function userOnOwnTab() {
  return owner === "user" || viewerTab() !== agentTab;
}

/** The person can use any tab the agent is not on; the agent's tab needs Take control. */
function userMay(command: Command) {
  const [action, operation, target] = command.args;

  if (action === "tab" && (operation === "new" || (operation && operation !== "close")))
    return true;

  if (action === "set" && operation === "viewport") return true;

  // Importing sign-ins only adds cookies, so it never needs control; clearing them does.
  if (command.cookies) return true;

  if (owner === "user") return true;

  if (action === "cookies") return false;

  if (action === "tab" && operation === "close") return Boolean(target) && target !== agentTab;

  return viewerTab() !== agentTab;
}

async function executeUser(command: Command) {
  if (!userMay(command))
    throw new Error("The agent is using this tab. Take control or switch to another tab.");

  // A native browser's cookies go into its partition on the desktop, never through here.
  if (native && command.cookies)
    throw new Error("Import cookies from your browser with Import cookies in Browser options.");

  if (command.cookies) {
    const path = "/tmp/comp-browser-cookies.json";

    try {
      await writeFile(path, JSON.stringify({ cookies: command.cookies, origins: [] }), {
        mode: 0o600,
      });
      await run(viewerSession, ["state", "load", path]);
      cookiesImported = true;
      changed = true;

      return "Cookies imported";
    } finally {
      await unlink(path).catch(() => undefined);
    }
  }

  if (command.args[0] === "mouse" && command.args[1] === "click") {
    await run(viewerSession, ["mouse", "move", ...command.args.slice(2)]);
    await run(viewerSession, ["mouse", "down"]);

    return run(viewerSession, ["mouse", "up"]);
  }

  const output = await run(viewerSession, command.args);

  if (command.args[0] === "set") paneSize = command.args.slice(2);

  if (command.args[0] === "tab" && command.args[1] !== "list") {
    await refreshViewer();
    // An idle page doesn't repaint for the stream: show the new tab at once with a still.
    await takeStill(frameAt, true);
  }

  return output;
}

/**
 * Shows the agent's cursor at each target before a step runs, while someone watches. With `lead`
 * the step waits for the cursor to arrive; later steps of one call don't wait (ADR 0052). Says
 * whether the cursor showed.
 */
async function showPointer(args: readonly string[], lead: boolean) {
  if (Date.now() - ackedAt > 3000 || !agentTab) return false;

  let shown = false;

  for (const target of pointerTargets(args)) {
    // oxlint-disable-next-line no-await-in-loop -- each target in turn, as the action moves
    const point = target.kind === "point" ? target : await elementPoint(target.target);

    if (!point) continue;

    shown = true;
    pointerSequence++;

    const pointer: BrowserPointer = {
      phase: "move",
      x: point.x,
      y: point.y,
      sequence: pointerSequence,
      tab: agentTab,
    };

    send({ t: "pointer", pointer });

    // oxlint-disable-next-line no-await-in-loop -- the cursor finishes moving first
    if (lead) await delay(AGENT_CURSOR_LEAD_MS);

    if (target.phase === "click") {
      send({ t: "pointer", pointer: { ...pointer, phase: "click", sequence: ++pointerSequence } });

      // oxlint-disable-next-line no-await-in-loop -- the ripple starts before the click
      if (lead) await delay(AGENT_CURSOR_CLICK_MS);
    }
  }

  return shown;
}

async function elementPoint(target: string) {
  try {
    await run(agentSession, ["scrollintoview", target]);

    return boxCentre(await run(agentSession, ["get", "box", target]));
  } catch {
    return null;
  }
}

/**
 * Waits for a change to land: the network goes quiet, up to `PAGE_SETTLE_MS`. Says whether it
 * did; a page that polls never does.
 */
function settle() {
  return run(
    agentSession,
    ["wait", "--load", "networkidle", "--timeout", String(PAGE_SETTLE_MS)],
    false,
  ).then(
    () => true,
    () => false,
  );
}

/**
 * The page as the agent sees it after its steps: text and controls with refs, after a change has
 * landed. A page still being replaced is read again a moment later.
 */
async function pageNow(afterChange: boolean) {
  const settled = !afterChange || (await settle());

  /* oxlint-disable no-await-in-loop -- each read follows the last */
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return pageText(await run(agentSession, ["snapshot", "-c"], false), settled);
    } catch (error) {
      if (!(error instanceof CommandFailed) || !/document changed|navigat/i.test(error.message))
        return null;

      await delay(250);
    }
  }
  /* oxlint-enable no-await-in-loop */

  return null;
}

function personHasControl() {
  return owner === "user";
}

/** Agent calls waiting for agent-browser to attach to the desktop's browser (native mode). */
const attachWaiters = new Set<() => void>();

/** How long an agent call waits for that, as the desktop's relay connects. */
const NATIVE_ATTACH_MS = 20_000;

/**
 * Native mode: waits until agent-browser is attached to the desktop's browser. Says whether it
 * is; a step run before then would start a browser of its own, which the attach then closes.
 */
async function untilAttached() {
  if (!native || nativeAttached) return true;

  const { promise, resolve } = Promise.withResolvers<boolean>();
  const resume = () => resolve(true);

  attachWaiters.add(resume);

  const timer = setTimeout(() => resolve(false), NATIVE_ATTACH_MS);
  const attached = await promise;

  clearTimeout(timer);
  attachWaiters.delete(resume);

  return attached;
}

/**
 * Runs the agent's steps in order and stops at the first that fails. The answer ends with the
 * page when a step changed it or one failed, so the agent needn't ask for it (ADR 0052).
 */
async function executeAgent(command: Command) {
  if (personHasControl()) throw new Error(USER_HAS_CONTROL);

  if (!(await untilAttached()))
    throw new Error(
      "The desktop app's browser is still connecting. Make the same call again; if it fails twice, ask the person to reopen this chat in the desktop app.",
    );

  const steps = command.steps ?? [command.args];
  const outcomes: StepResult[] = [];
  let pointed = false;
  // A step changed the page and nothing has waited for that to land yet.
  let unsettled = false;
  let failure: "step" | "control" | undefined;

  /* oxlint-disable no-await-in-loop -- steps run in order, each on the page the last left */
  for (const args of steps) {
    const action = args[0] ?? "";

    // The person can take control between steps.
    if (personHasControl()) {
      outcomes.push({ action, output: USER_HAS_CONTROL, failed: true });
      failure = "control";
      break;
    }

    try {
      // A read right after a change waits for it, or a submit would read the old page.
      const settled = unsettled && readsPage(args) ? await settle() : true;

      if (readsPage(args)) unsettled = false;

      if (await showPointer(args, !pointed)) pointed = true;
      const output = (await run(agentSession, args, false)).trim();

      outcomes.push({
        action,
        output: settled ? output : `${STILL_LOADING}\n${output}`,
        failed: false,
      });

      if (changesPage(args)) unsettled = true;
      else if (action === "wait") unsettled = false;
    } catch (error) {
      outcomes.push({
        action,
        output: error instanceof Error ? error.message : BROWSER_ACTION_FAILED,
        failed: true,
      });
      failure = "step";
      break;
    }
  }
  /* oxlint-enable no-await-in-loop */

  const page =
    failure === "step" || (!failure && needsPage(steps)) ? await pageNow(unsettled) : null;

  const answer = stepReport(outcomes, steps.length, page);

  if (failure) throw new CommandFailed(answer);

  return answer;
}

let agentLane = Promise.resolve();
let viewerLane = Promise.resolve();

function finish(command: Command, work: () => Promise<string>) {
  return async () => {
    try {
      if (command.expiresAt < Date.now())
        throw new Error("This action expired before it could run");
      report({ id: command.id, ok: true, output: await work() });
    } catch (error) {
      // The agent reads agent-browser's reason; the person's pane keeps a plain message.
      const output =
        error instanceof CommandFailed && command.source === "user"
          ? BROWSER_ACTION_FAILED
          : error instanceof Error
            ? error.message
            : BROWSER_ACTION_FAILED;

      report({ id: command.id, ok: false, output: output.slice(0, 100000) });
    }

    changed = true;
  };
}

// Each session runs its commands in order, and neither waits for the other.
function dispatch(command: Command) {
  if (command.owner) {
    owner = command.owner;
    changed = true;
    sendOwner();
    report({ id: command.id, ok: true, output: "Control changed" });

    return;
  }

  if (command.source === "agent") {
    agentBusy++;
    agentLane = agentLane
      .then(
        finish(command, async () => {
          try {
            return await executeAgent(command);
          } finally {
            void refreshAgent();
          }
        }),
      )
      .finally(() => {
        agentBusy--;
      });
  } else viewerLane = viewerLane.then(finish(command, () => executeUser(command)));
}

function sameTabs(a: Tab[], b: Tab[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function setViewerTabs(tabs: Tab[]) {
  const next = tabs.slice(0, 100);

  if (sameTabs(next, viewerTabs)) return;
  viewerTabs = next;
  changed = true;
}

let stream: WebSocket | undefined;
let viewerReady = false;
let following = true;

/** Applies the person's input to the tab they're on, straight through agent-browser's stream. */
function applyInput(input: ViewerInput) {
  if (stream?.readyState !== WebSocket.OPEN || !userOnOwnTab()) return;

  for (const each of streamInputs(input)) stream.send(JSON.stringify(each));
}

async function connectViewer() {
  viewerReady = false;
  stream?.close();
  const cdp = cdpResponse.parse(JSON.parse(await run(agentSession, ["get", "cdp-url"])));
  // A daemon keeps its first CDP endpoint; restart it to attach to a relaunched browser.
  await run(viewerSession, ["close"]).catch(() => undefined);
  await run(viewerSession, ["connect", cdp.data.cdpUrl]);
  const status = streamStatus.parse(JSON.parse(await run(viewerSession, ["stream", "status"])));

  // One frame in flight: the next comes when a pane acks this one (ADR 0047).
  const socket = new WebSocket(
    `ws://127.0.0.1:${status.data.port}/?pacing=ack&maxFps=${STREAM_MAX_FPS}`,
  );

  socket.addEventListener("message", (event) => {
    try {
      const message = streamMessage.safeParse(JSON.parse(String(event.data)));

      if (!message.success) return;

      if (message.data.type === "tabs") {
        setViewerTabs(message.data.tabs);

        return;
      }

      frameAt = Date.now();
      viewport = message.data.metadata && {
        width: message.data.metadata.deviceWidth,
        height: message.data.metadata.deviceHeight,
      };

      forwardFrame({
        header: {
          seq: message.data.seq,
          tab: viewerTab() ?? "",
          width: viewport?.width ?? 1,
          height: viewport?.height ?? 1,
          at: frameAt,
        },
        jpeg: Buffer.from(message.data.data, "base64"),
      });
    } catch {
      // Ignore incomplete messages.
    }
  });
  socket.addEventListener("close", () => {
    if (stream === socket) viewerReady = false;
  });
  stream = socket;
  following = true;
  viewerReady = true;

  if (paneSize) await run(viewerSession, ["set", "viewport", ...paneSize]).catch(() => undefined);
  await refreshViewer();
}

function forwardFrame(frame: { header: FrameHeader; jpeg: Uint8Array }) {
  lastFrame = frame;

  if (agent?.readyState === WebSocket.OPEN) agent.send(encodeFrame(frame.header, frame.jpeg));
}

async function refreshViewer() {
  try {
    setViewerTabs(
      tabResponse.parse(JSON.parse(await run(viewerSession, ["tab", "list"]))).data.tabs,
    );
  } catch {
    viewerReady = false;
  }
}

/**
 * A screenshot at the page's device scale, sent as a still frame. Chromium streams frames at CSS
 * pixel size, so a settled page on a high-density screen looks soft; a tab switch on an idle page
 * sends nothing at all.
 */
async function takeStill(after: number, always = false) {
  const path = "/tmp/comp-browser-still.jpg";

  if (!always && Number(paneSize?.[2] ?? 1) <= 1) return;

  try {
    await run(viewerSession, [
      "screenshot",
      "--screenshot-format",
      "jpeg",
      "--screenshot-quality",
      "70",
      path,
    ]);
    const still = await readFile(path);

    // A frame that arrived during the capture is newer than the still.
    if (frameAt !== after || still.length > 3_000_000) return;

    forwardFrame({
      header: {
        seq: lastFrame?.header.seq ?? 0,
        tab: viewerTab() ?? "",
        width: viewport?.width ?? Number(paneSize?.[0] ?? 1),
        height: viewport?.height ?? Number(paneSize?.[1] ?? 1),
        at: Date.now(),
        still: true,
      },
      jpeg: still,
    });
  } catch {
    // The streamed frame stays.
  }
}

let agentRefresh: Promise<void> | undefined;
let refreshAgain = false;

/** Background tabs are throttled and hidden; keep the agent's tab running at full speed. */
function refreshAgent(): Promise<void> {
  // Only `attachNative` attaches agent-browser to the desktop: a command before then could start
  // a browser of its own in the sandbox.
  if (native && !nativeAttached) return Promise.resolve();

  if (agentRefresh) {
    refreshAgain = true;

    return agentRefresh;
  }

  agentRefresh = (async () => {
    try {
      const listing = tabResponse.parse(JSON.parse(await run(agentSession, ["tab", "list"])));
      const next = listing.data.tabs.find((tab) => tab.active)?.targetId;

      if (native) {
        if (next && next !== agentTab) {
          agentTab = next;
          changed = true;
        }

        return;
      }

      if (!next || (next === agentTab && !following)) return;
      const previous = agentTab;
      const watching = following || viewerTab() === previous;
      agentTab = next;
      following = false;
      changed = true;

      viewerLane = viewerLane.then(async () => {
        await run(viewerSession, ["tab", "keep", "live", next]).catch(() => undefined);

        if (previous && previous !== next)
          await run(viewerSession, ["tab", "keep", "throttled", previous]).catch(() => undefined);

        // Follow the agent to a new tab only when the person was watching it.
        if (watching && viewerTab() !== next) {
          await run(viewerSession, ["tab", next]).catch(() => undefined);
          await refreshViewer();
          await takeStill(frameAt, true);
        }

        return undefined;
      });
    } catch {
      // The next refresh retries; a native browser that stopped answering is attached again.
      if (native && nativeAttached) {
        nativeAttached = false;
        changed = true;
      }
    } finally {
      agentRefresh = undefined;

      if (refreshAgain) {
        refreshAgain = false;
        void refreshAgent();
      }
    }
  })();

  return agentRefresh;
}

const executable = await readFile("/workspace/browser/executable", "utf8").catch(() => "");

if (executable.trim()) process.env["AGENT_BROWSER_EXECUTABLE_PATH"] = executable.trim();

const relayEndpoint = process.env["COMP_BROWSER_RELAY_ENDPOINT"];
const relayLease = process.env["COMP_BROWSER_RELAY_LEASE"];

const relay =
  relayEndpoint && relayLease ? await startRelayProxy(relayEndpoint, token, relayLease) : undefined;

if (relay) process.env["AGENT_BROWSER_PROXY"] = relay.url;

if (native && !relay) throw new Error("A native browser needs the desktop relay");

const nativeCdp = native && relay ? startNativeCdp(relay) : undefined;

// A daemon retains launch flags. Restart it when reconnecting or changing the network.
await run(viewerSession, ["close"]).catch(() => undefined);

await run(agentSession, ["close"]).catch(() => undefined);

if (!native) await run(agentSession, ["open", "about:blank"]);

/** The desktop's control stream (native mode): who has the browser, sent on every change. */
let control: Duplex | undefined;
let controlOpening = false;

function sendOwner() {
  if (!native || !relay?.connected()) return;

  if (control && !control.destroyed) {
    control.write(`${JSON.stringify({ owner })}\n`);

    return;
  }

  if (controlOpening) return;

  controlOpening = true;
  relay
    .openStream(NATIVE_CONTROL.host, NATIVE_CONTROL.port)
    .then((opened) => {
      control = opened;
      opened.once("close", () => {
        if (control === opened) control = undefined;
      });

      return opened.write(`${JSON.stringify({ owner })}\n`);
    })
    .catch(() => undefined)
    .finally(() => {
      controlOpening = false;
    });
}

/** Attaches agent-browser to the desktop's browser once the relay is up. */
async function attachNative() {
  if (!nativeCdp || !relay?.connected()) return;

  await run(agentSession, ["close"]).catch(() => undefined);
  await run(agentSession, ["connect", nativeCdp.url]);
  nativeAttached = true;
  changed = true;

  for (const resume of attachWaiters) resume();
  attachWaiters.clear();
  await refreshAgent();
}

/** The state the panes see. */
function state(): BrowserState {
  const active = viewerTabs.find((tab) => tab.active);

  // The desktop lists a native browser's tabs itself; the pane reads them there.
  if (native)
    return {
      connected: nativeAttached && (relay?.connected() ?? false),
      mode: "native",
      network: "device",
      networkConnected: relay?.connected() ?? false,
      owner,
      cookiesImported,
      tabs: agentTab ? [{ id: agentTab, title: "", url: "", active: false, agent: true }] : [],
      url: "",
      title: "Browser",
      updatedAt: Date.now(),
      worker: workerVersion,
    };

  return {
    connected: viewerReady,
    mode: "sandbox",
    network: relay ? "device" : "cloud",
    networkConnected: relay?.connected() ?? true,
    owner,
    cookiesImported,
    // Frame metadata counts device pixels; input needs the CSS size the pane asked for.
    viewport: paneSize ? { width: Number(paneSize[0]), height: Number(paneSize[1]) } : viewport,
    tabs: viewerTabs.map((tab) => ({
      id: tab.targetId,
      title: tabTitle(tab).slice(0, 1024),
      url: tab.url.slice(0, 8192),
      active: tab.active,
      agent: tab.targetId === agentTab,
    })),
    url: active?.url.slice(0, 8192) ?? "",
    title: active ? tabTitle(active).slice(0, 1024) : "Browser",
    updatedAt: Date.now(),
    worker: workerVersion,
  };
}

// The agent's socket (ADR 0047). The token is the browser's own, scoped to this session.
let agent: WebSocket | undefined;
let revoked = false;

function send(message: WorkerMessage) {
  if (agent?.readyState === WebSocket.OPEN) agent.send(JSON.stringify(message));
}

/** A result goes out at once, or waits for the socket to come back. */
function report(result: CommandResult) {
  if (agent?.readyState === WebSocket.OPEN) send({ t: "result", result });
  else results.push(result);
}

/** The agent's message as an update; the agent sends only JSON text. */
function readUpdate(event: MessageEvent) {
  try {
    return workerUpdate.safeParse(JSON.parse(String(event.data)));
  } catch {
    return null;
  }
}

function handle(event: MessageEvent) {
  const parsed = readUpdate(event);

  if (!parsed?.success) return;

  const update = parsed.data;

  switch (update.t) {
    case "command": {
      const command = browserCommand.safeParse(update.command);

      if (command.success) dispatch(command.data);

      break;
    }

    case "input":
      applyInput(update.input);
      break;
    case "ack":
      ackedAt = Date.now();
      stream?.send(JSON.stringify({ type: "ack", seq: update.seq }));
      break;
    case "config":
      stream?.send(JSON.stringify({ type: "config", maxFps: update.maxFps }));
      break;
    case "still":
      viewerLane = viewerLane.then(() => takeStill(frameAt));
      break;
    case "watching":
      // A native pane shows the browser itself, so the agent's cursor plays.
      ackedAt = Date.now();
      break;
    default:
      // A pane started watching: show it the current frame, and let the stream run again.
      ackedAt = Date.now();

      if (lastFrame) forwardFrame(lastFrame);

      if (lastFrame) stream?.send(JSON.stringify({ type: "ack", seq: lastFrame.header.seq }));
  }
}

function connectAgent() {
  const url = new URL(`${endpoint}/ws`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  // Bun's WebSocket takes request headers in its second argument.
  const socket: WebSocket = Reflect.construct(WebSocket, [
    url.href,
    { headers: { authorization: `Bearer ${token}` } },
  ]);

  socket.binaryType = "arraybuffer";

  socket.addEventListener("open", () => {
    changed = true;

    for (const result of results.splice(0)) send({ t: "result", result });
  });
  socket.addEventListener("message", handle);
  socket.addEventListener("close", (event) => {
    if (agent === socket) agent = undefined;

    // A refused token: this bridge was replaced or expired.
    if (event.code === 4401) revoked = true;
  });
  agent = socket;
}

// Keeps the viewer session, the agent's tab, the state and the agent's socket current.
/* oxlint-disable no-await-in-loop */
let connectAt = 0;
let refreshAt = 0;
let heartbeatAt = 0;
let socketAt = 0;
let viewerQueued = false;

function queueViewer(work: () => Promise<void>) {
  if (viewerQueued) return;
  viewerQueued = true;
  viewerLane = viewerLane.then(work).finally(() => {
    viewerQueued = false;
  });
}

while (!revoked) {
  const now = Date.now();

  if (!agent && now >= socketAt) {
    socketAt = now + 1000;
    connectAgent();
  }

  // Every heartbeat, so a desktop that reconnected learns who has the browser.
  if (native && now >= heartbeatAt) sendOwner();

  if (native && !nativeAttached && now >= connectAt) {
    connectAt = now + 3000;
    queueViewer(() => attachNative().catch(() => undefined));
  }

  if (!native && !viewerReady && now >= connectAt) {
    connectAt = now + 3000;
    queueViewer(() => connectViewer().catch(() => undefined));
  }

  // A settled page on a high-density screen gets a sharp still.
  if (viewerReady && frameAt !== stillFor && now - frameAt > 400) {
    stillFor = frameAt;
    viewerLane = viewerLane.then(() => takeStill(stillFor));
  }

  // Not while the agent works: its steps share agent-browser, and each call refreshes after.
  if (now >= refreshAt && agentBusy === 0) {
    refreshAt = now + 1500;
    void refreshAgent();

    if (viewerReady && !native) queueViewer(refreshViewer);
  }

  // State goes out when it changes, and every two seconds so the agent knows the browser runs.
  if (changed || now >= heartbeatAt) {
    changed = false;
    heartbeatAt = now + 2000;
    send({ t: "state", state: state() });
  }

  await delay(50);
}
/* oxlint-enable no-await-in-loop */

stream?.close();

agent?.close();

nativeCdp?.close();

relay?.close();
