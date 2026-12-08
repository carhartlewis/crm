// Runs only inside the Eve sandbox, with its own browser and no Comp AI credentials.
import { startNativeCdp, startRelayProxy } from "./relay-proxy.ts";
import { z } from "zod";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
  type BrowserActivity,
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
  CAPTURE_MARKER,
  EXPAND_SCROLLERS,
  PAGE_SETTLE_MS,
  RESTORE_SCROLLERS,
  STILL_LOADING,
  AWAIT_SIGNIN,
  SIGNIN_CHECK_MS,
  SIGNIN_MARKER,
  SIGNIN_WAIT_MS,
  captureRequest,
  changesPage,
  commandError,
  needsPage,
  pageText,
  isSignInPage,
  readsPage,
  signedIn,
  stepActivity,
  stepReport,
  type StepResult,
} from "./steps.ts";
import {
  activityCues,
  followsAgent,
  tabChange,
  tabTitle,
  viewHold,
  type ActivityEnd,
  type ActivityOutcome,
} from "./activity.ts";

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

/** The sign-in page the agent waits on for the person, and since when. */
let signin: { url: string; since: number } | null = null;

/** The running sign-in wait; a new agent command stops it. */
let signinWait: { cancelled: boolean } | null = null;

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

/** Someone watches the browser: a pane painted a frame or said so within three seconds. */
const watched = () => Date.now() - ackedAt <= 3000;

/**
 * What the agent is doing, for the panes (ADR 0065). Cues go out whether or not anyone watches;
 * a pane that attaches gets the one running. Ids restart with each worker, so each run has its own.
 */
const activity = activityCues({
  run: randomBytes(6).toString("hex"),
  send: (cue: BrowserActivity) => send({ t: "activity", activity: cue }),
});

/** The view held still while a shot changes the page's layout (ADR 0065). */
const hold = viewHold();

/** The agent session's last tab listing, to tell a new tab from a switch or a close. */
let agentTabs: Tab[] | undefined;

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

function viewerTab() {
  return viewerTabs.find((tab) => tab.active)?.targetId;
}

/** The person's command: they share the browser with the agent and may use any tab. */
async function executeUser(command: Command) {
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
  if (!watched() || !agentTab) return false;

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

/** Where captures wait for the browser tool to read them; only this worker writes here. */
const CAPTURE_DIR = "/tmp/comp-captures";

const captureProbe = z.object({
  data: z.object({
    result: z.string(),
  }),
});

const pageProbe = z.object({
  url: z.string().max(4096),
  title: z.string(),
  width: z.number(),
  height: z.number(),
  scale: z.number(),
  userAgent: z.string(),
  text: z.string(),
});

const screenshotResult = z.object({ data: z.object({ path: z.string() }) });

/** The width evidence is captured at, as the desktop app's `CAPTURE_WIDTH`. */
const CAPTURE_WIDTH = 1440;

/** A PNG's width from its header, or null for anything else. */
function pngWidth(png: Uint8Array) {
  const signature = [0x89, 0x50, 0x4e, 0x47];

  if (png.length < 24 || signature.some((byte, index) => png[index] !== byte)) return null;

  return new DataView(png.buffer, png.byteOffset, png.byteLength).getUint32(16);
}

/** A step that held the pane's view: the still that shows the page again once it let go. */
interface HeldStep {
  still?: Promise<void>;
}

/** The pane following the agent to a tab, until it shows there. */
let followed: { readonly tab: string; readonly done: Promise<void> } | undefined;

/** The longest a shot waits for the pane to land on the agent's tab before it starts. */
const FOLLOW_WAIT_MS = 500;

/**
 * The pane shows the agent's tab, or is on its way there, so a shot that changes its layout would
 * show there.
 */
const viewOnAgent = () =>
  !native && viewerReady && (viewerTab() === agentTab || followed?.tab === agentTab);

/**
 * Gives the pane a moment to land on the tab the agent just moved to, so a shot right after a tab
 * step holds the new tab's view, not the old one's (ADR 0065).
 */
async function viewFollowed() {
  if (followed) await Promise.race([followed.done.catch(() => undefined), delay(FOLLOW_WAIT_MS)]);
}

/**
 * Holds the pane's view still while a shot changes the page's layout, so the person never sees
 * it widen, grow or snap back (ADR 0065). The release returns the still that shows the page again.
 */
function holdView() {
  const release = hold.begin();

  return () => letViewGo(release());
}

/** The view moves again: the person's queued keys go through, then a still of the page as it is. */
function letViewGo(keys: ViewerInput[] | null) {
  if (!keys) return Promise.resolve();

  for (const key of keys) applyInput(key);

  const still = viewerLane.then(() => takeStill(frameAt, true));
  viewerLane = still;

  return still;
}

/**
 * A step agent-browser runs as it is. A full-page screenshot of the tab the pane shows holds its
 * view, since the page grows for the shot (ADR 0065).
 */
async function plainStep(args: string[], held: HeldStep) {
  const fullShot = args[0] === "screenshot" && args.includes("--full");

  if (fullShot) await viewFollowed();

  const release = fullShot && viewOnAgent() ? holdView() : undefined;

  try {
    return (await run(agentSession, args, false)).trim();
  } finally {
    if (release) held.still = release();
  }
}

/**
 * A `capture` step (ADR 0058): a screenshot from the browser, and the page's address, title,
 * viewport and a hash of its text, read from the browser itself. The answer is one marker line
 * that the browser tool replaces with the capture's id; the agent never sees the file.
 */
async function captureStep(args: readonly string[], held: HeldStep) {
  const request = captureRequest(args);

  if (!request.ok) throw new CommandFailed(request.message);

  await mkdir(CAPTURE_DIR, { recursive: true, mode: 0o700 });
  const path = `${CAPTURE_DIR}/${randomBytes(16).toString("hex")}.png`;
  const capturedAt = new Date().toISOString();

  // Evidence is captured at a desktop width, not the pane's: a narrow pane shows a page's compact
  // layout, without its columns. The desktop app widens a native tab for the shot itself; the
  // sandbox browser is widened here and given back to the pane after.
  const widened = !native && Number(paneSize?.[0] ?? 0) < CAPTURE_WIDTH;
  const changesLayout = widened || request.fullPage;

  if (changesLayout) await viewFollowed();

  const release = changesLayout && viewOnAgent() ? holdView() : undefined;
  let shot: z.infer<typeof screenshotResult>;

  try {
    if (widened) await run(agentSession, ["set", "viewport", String(CAPTURE_WIDTH), "900"]);

    // A native pane freezes its view when the capture starts: give it that long before the
    // page's scrolling panels grow (ADR 0065).
    if (native && request.fullPage && watched()) await delay(AGENT_CURSOR_LEAD_MS);

    // A list that scrolls inside its own panel grows to its full height for a full-page capture,
    // so every row is in it; its styles come back right after.
    if (request.fullPage)
      await run(agentSession, ["eval", EXPAND_SCROLLERS]).catch(() => undefined);

    shot = screenshotResult.parse(
      JSON.parse(
        // PNG whatever the session's default: the sandbox sets JPEG for the pane's frames.
        await run(agentSession, [
          "screenshot",
          ...(request.fullPage ? ["--full"] : []),
          "--screenshot-format",
          "png",
          path,
        ]).finally(async () => {
          if (request.fullPage)
            await run(agentSession, ["eval", RESTORE_SCROLLERS]).catch(() => undefined);

          if (widened && paneSize)
            await run(agentSession, ["set", "viewport", ...paneSize]).catch(() => undefined);
        }),
      ),
    );
  } finally {
    // The page is back at the pane's size: the view moves again.
    if (release) held.still = release();
  }

  const probe = captureProbe.parse(
    JSON.parse(
      await run(agentSession, [
        "eval",
        "JSON.stringify({url:location.href,title:document.title,width:innerWidth,height:innerHeight,scale:devicePixelRatio,userAgent:navigator.userAgent,text:document.body?document.body.innerText:''})",
      ]),
    ),
  );

  const page = pageProbe.parse(JSON.parse(probe.data.result));

  // The page's width as captured: the shot's own width, since the page went back to the pane's.
  const shotWidth = pngWidth(await readFile(shot.data.path));
  const width = Math.max(page.width, shotWidth ? shotWidth / (page.scale || 1) : 0);

  const facts = {
    url: page.url,
    title: page.title.slice(0, 500),
    capturedAt,
    fullPage: request.fullPage,
    viewport: {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(page.height)),
      deviceScale: page.scale,
    },
    userAgent: page.userAgent.slice(0, 512),
    textSha256: page.text ? createHash("sha256").update(page.text).digest("hex") : null,
  };

  const payload = { path: shot.data.path, evidenceId: request.evidenceId, facts };

  return `${CAPTURE_MARKER}${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}

/**
 * Runs the agent's steps in order and stops at the first that fails. The answer ends with the
 * page when a step changed it or one failed, so the agent needn't ask for it (ADR 0052).
 */
async function executeAgent(command: Command) {
  if (!(await untilAttached()))
    throw new Error(
      "The desktop app's browser is still connecting. Make the same call again; if it fails twice, ask the person to reopen this chat in the desktop app.",
    );

  const steps = command.steps ?? [command.args];

  // The browser tool's own step: wait for the person to sign in.
  if (steps[0]?.[0] === AWAIT_SIGNIN) return awaitSignin(steps[0][1] ?? "");

  const outcomes: StepResult[] = [];
  let pointed = false;
  // A step changed the page and nothing has waited for that to land yet.
  let unsettled = false;
  let failure: "step" | undefined;
  // A navigation the pane shows loading until a settle says the page landed (ADR 0065).
  let loading: ActivityEnd | undefined;

  const landed = () => {
    loading?.("done");
    loading = undefined;
  };

  let page: string | null;

  try {
    /* oxlint-disable no-await-in-loop -- steps run in order, each on the page the last left */
    for (const args of steps) {
      const action = args[0] ?? "";

      try {
        const reads = readsPage(args);
        // A read right after a change waits for it, or a submit would read the old page.
        const settled = unsettled && reads ? await settle() : true;

        if (reads) {
          unsettled = false;
          landed();
        }

        // The pane shows what the step does while it runs (ADR 0065). A tab step's cue comes
        // from the tab listing once it has run, which names the tab.
        const cue = stepActivity(args);

        if (cue) landed();

        const end =
          cue && cue.kind !== "tab" && agentTab
            ? activity.begin({ ...cue, tab: agentTab })
            : undefined;

        const held: HeldStep = {};
        let outcome: ActivityOutcome = "failed";
        let output: string;

        try {
          if (await showPointer(args, !pointed)) pointed = true;

          output =
            action === "capture"
              ? await captureStep(args.slice(1), held)
              : await plainStep(args, held);
          outcome = "done";
        } finally {
          // A shot that held the view ends once the still of the page as it is again is queued.
          if (held.still) await Promise.race([held.still, delay(1500)]);

          if (cue?.kind === "navigate" && outcome === "done") loading = end;
          else end?.(outcome);
        }

        // The agent is on another tab now: the pane follows, and later steps point at that tab.
        if (cue?.kind === "tab") await refreshAgent();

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

    page = failure === "step" || (!failure && needsPage(steps)) ? await pageNow(unsettled) : null;
  } finally {
    // The page read after the steps waited for a navigation to land; with no read, the call's end
    // ends it.
    landed();
    // Every hold is let go in its own step; one that wasn't must not leave the view frozen.
    void letViewGo(hold.reset());
  }

  // A page change that lands on a sign-in page: the browser tool waits for the person there.
  const login = steps.some(changesPage) ? await agentSigninPage() : null;
  const summary = stepReport(outcomes, steps.length, page);
  const answer = login ? `${summary}\n${SIGNIN_MARKER}${login}` : summary;

  if (failure) throw new CommandFailed(answer);

  return answer;
}

/** The agent tab's address, from the tab list, which reads no page. */
async function agentTabUrl() {
  const listing = tabResponse.parse(JSON.parse(await run(agentSession, ["tab", "list"])));

  const tab =
    listing.data.tabs.find((each) => each.targetId === agentTab) ??
    listing.data.tabs.find((each) => each.active);

  return tab?.url ?? "";
}

/** The agent tab's address when it is a sign-in page; null otherwise. */
async function agentSigninPage() {
  const url = await agentTabUrl().catch(() => "");

  return url && isSignInPage(url) ? url : null;
}

/**
 * Waits for the person to sign in on the agent's tab: the pane shows the wait, and every
 * `SIGNIN_CHECK_MS` the tab's address is read. It ends when the tab leaves the sign-in page,
 * after `SIGNIN_WAIT_MS`, or when the agent sends another command.
 */
async function awaitSignin(startUrl: string) {
  const wait = { cancelled: false };
  const since = Date.now();

  signinWait = wait;
  signin = { url: startUrl, since };
  changed = true;

  try {
    /* oxlint-disable no-await-in-loop -- one look at the tab every few seconds */
    while (!wait.cancelled && Date.now() - since < SIGNIN_WAIT_MS) {
      await delay(SIGNIN_CHECK_MS);

      const url = await agentTabUrl().catch(() => "");

      if (signedIn(startUrl, url)) {
        const page = await pageNow(true);

        return `The person signed in.\n\nThe page now:\n${page}`;
      }
    }
    /* oxlint-enable no-await-in-loop */

    return wait.cancelled
      ? "Stopped waiting for the sign-in."
      : `The person has not signed in after ${SIGNIN_WAIT_MS / 60_000} minutes.`;
  } finally {
    if (signinWait === wait) signinWait = null;

    signin = null;
    changed = true;
  }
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
  if (command.source === "agent") {
    // A new agent command ends a sign-in wait: the agent moved on.
    if (signinWait && command.steps?.[0]?.[0] !== AWAIT_SIGNIN) signinWait.cancelled = true;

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

/**
 * Applies the person's input to the tab they're on, straight through agent-browser's stream. While
 * the view is held, a press, move or wheel would land on a layout they can't see, so it is
 * dropped; keys and button releases wait for the hold to end.
 */
function applyInput(input: ViewerInput) {
  if (stream?.readyState !== WebSocket.OPEN || !hold.input(input)) return;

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

      // The view is held while a shot changes the layout (ADR 0065): the pane keeps the frame from
      // before it, and the ack keeps the stream coming for when it ends.
      if (hold.held()) {
        socket.send(JSON.stringify({ type: "ack", seq: message.data.seq }));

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

  if (hold.held() || (!always && Number(paneSize?.[2] ?? 1) <= 1)) return;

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
      const tabs = listing.data.tabs;
      const next = tabs.find((tab) => tab.active)?.targetId;
      const before = agentTabs;

      agentTabs = tabs;

      if (native) {
        if (next && next !== agentTab) {
          const previous = agentTab;

          agentTab = next;
          changed = true;

          // The desktop pane moves to the agent's tab itself; the cue names the change.
          if (previous)
            activity.begin({
              kind: "tab",
              tab: next,
              from: previous,
              ...tabChange(previous, next, before, tabs),
            })("done");
        }

        return;
      }

      if (!next || (next === agentTab && !following)) return;
      const previous = agentTab;
      const watching = followsAgent({ following, viewing: viewerTab(), previous, tabs });
      agentTab = next;
      following = false;
      changed = true;

      // The agent moved to another tab: the pane says so and, when it follows, reveals the new tab
      // once it shows there (ADR 0065).
      const end =
        previous && previous !== next
          ? activity.begin({
              kind: "tab",
              tab: next,
              from: previous,
              follow: watching,
              ...tabChange(previous, next, before, tabs),
            })
          : undefined;

      if (!watching) end?.("done");

      const follow = async () => {
        try {
          await run(viewerSession, ["tab", "keep", "live", next]).catch(() => undefined);

          if (previous && previous !== next)
            await run(viewerSession, ["tab", "keep", "throttled", previous]).catch(() => undefined);

          // Follow the agent to a new tab only when the person was watching it.
          if (watching && viewerTab() !== next) {
            await run(viewerSession, ["tab", next]).catch(() => undefined);
            await refreshViewer();
            await takeStill(frameAt, true);
          }
        } finally {
          if (followed?.tab === next) followed = undefined;
          end?.("done");
        }
      };

      viewerLane = viewerLane.then(follow);

      // A shot right after this step holds the view from the moment the pane lands here.
      if (watching) followed = { tab: next, done: viewerLane };
    } catch {
      // The next refresh retries; a native browser that stopped answering is attached again.
      if (native && nativeAttached) {
        nativeAttached = false;
        changed = true;
      }
    } finally {
      agentRefresh = undefined;

      // A refresh asked for while this one ran reads the tabs again; whoever awaited this one
      // waits for that too, so a tab step sees the tab it moved to.
      if (refreshAgain) {
        refreshAgain = false;
        await refreshAgent();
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
      signin,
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
    signin,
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
    default: {
      // A pane started watching: show it the current frame and what the agent is doing, and let
      // the stream run again.
      ackedAt = Date.now();

      if (lastFrame) forwardFrame(lastFrame);

      if (lastFrame) stream?.send(JSON.stringify({ type: "ack", seq: lastFrame.header.seq }));

      const running = activity.current();

      if (running) send({ t: "activity", activity: running });
    }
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

  if (native && !nativeAttached && now >= connectAt) {
    connectAt = now + 3000;
    queueViewer(() => attachNative().catch(() => undefined));
  }

  if (!native && !viewerReady && now >= connectAt) {
    connectAt = now + 3000;
    queueViewer(() => connectViewer().catch(() => undefined));
  }

  // A shot lets the view go in its own step; one held this long lost its release.
  if (hold.stale()) void letViewGo(hold.reset());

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
