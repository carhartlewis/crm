import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolContext } from "eve/tools";
import { publicRoutePath } from "eve/channels";
import type { BrowserState } from "@comp/core/browser-stream";
import { compCaller } from "../../agents/comp/agent/lib/comp-caller.ts";
import {
  claimBrowserStartup,
  browserRegistration,
  readBrowserView,
  registerBrowser,
} from "./broker.ts";
// oxlint-disable-next-line import/default -- Eve embeds ?raw imports as text at build time.
import worker from "./worker.ts?raw";
// oxlint-disable-next-line import/default -- Standalone sources copied into the sandbox.
import proxySource from "./relay-proxy.ts?raw";
// oxlint-disable-next-line import/default -- Standalone sources copied into the sandbox.
import activitySource from "./activity.ts?raw";
import {
  wireSource,
  socketsSource,
  linkSource,
  streamSource,
  stepsSource,
} from "@comp/core/browser-relay/sources";
import { desktopRelay, type DesktopRelay } from "./relay.ts";

/** The worker's files in the sandbox, by path. */
const workerFiles = {
  "browser/worker.ts": worker,
  "browser/relay-proxy.ts": proxySource,
  "browser/activity.ts": activitySource,
  "browser/wire.ts": wireSource,
  "browser/sockets.ts": socketsSource,
  "browser/link.ts": linkSource,
  "browser/stream.ts": streamSource,
  "browser/steps.ts": stepsSource,
};

/** This code's worker: a browser started by another version is restarted (ADR 0052). */
const WORKER_VERSION = createHash("sha256")
  .update(Object.values(workerFiles).join("\0"))
  .digest("hex")
  .slice(0, 16);

const ownerFile = z.object({
  userId: z.string(),
  workspaceId: z.string(),
  network: z.enum(["device", "cloud"]).optional(),
});

const OWNER_PATH = ".comp-browser/owner.json";

/** A browser worker that answered recently, from this code, on this network and mode. */
function isRunning(view: BrowserState | null, network: string, mode: string) {
  return (
    view !== null &&
    Date.now() - view.updatedAt < 45000 &&
    view.worker === WORKER_VERSION &&
    view.network === network &&
    view.mode === mode
  );
}

/** Where the browser browses from: the desktop's network when it has one (ADR 0049). */
function placement(desktop: DesktopRelay | null, savedNetwork: "device" | "cloud" | undefined) {
  const network = desktop || savedNetwork === "device" ? "device" : "cloud";

  if (network === "device" && (!desktop || desktop.updatedAt < Date.now() - 15000))
    throw new Error("Open this chat in the desktop app to reconnect the browser to your network.");

  // The desktop shows the browser natively when it says it can (ADR 0049).
  const mode = network === "device" && desktop?.native ? "native" : "sandbox";

  return { network, mode } as const;
}

/**
 * Makes sure this chat's browser runs for the caller. A running browser costs one Redis round
 * trip; the sandbox is touched only to start one.
 */
export async function ensureBrowser(ctx: ToolContext) {
  const caller = compCaller(ctx.session.auth.current);

  if (!caller?.workspaceId) throw new Error("A signed-in workspace member is required");
  const session = ctx.session.id;

  const [existing, desktop, view] = await Promise.all([
    browserRegistration(session),
    desktopRelay(session),
    readBrowserView(session),
  ]);

  if (
    existing &&
    (existing.userId !== caller.userId || existing.workspaceId !== caller.workspaceId)
  )
    throw new Error("This browser belongs to another member");

  // The registration holds the owner while it lasts; the sandbox's file outlives it.
  if (existing) {
    const { network, mode } = placement(desktop, undefined);

    if (isRunning(view, network, mode)) return;
  }

  const sandbox = await ctx.getSandbox();
  const savedOwner = await sandbox.readTextFile({ path: OWNER_PATH });
  let savedNetwork: "device" | "cloud" | undefined;

  if (savedOwner) {
    const owner = ownerFile.parse(JSON.parse(savedOwner));

    savedNetwork = owner.network;

    if (owner.userId !== caller.userId || owner.workspaceId !== caller.workspaceId)
      throw new Error("This browser belongs to another member");
  }

  const { network, mode } = placement(desktop, savedNetwork);

  if (existing && isRunning(view, network, mode)) return;

  if (!(await claimBrowserStartup(session))) return;

  const registration = await registerBrowser(session, caller.userId, caller.workspaceId);
  await sandbox.writeTextFile({
    path: OWNER_PATH,
    content: JSON.stringify({ userId: caller.userId, workspaceId: caller.workspaceId, network }),
  });

  await Promise.all(
    Object.entries(workerFiles).map(([path, content]) => sandbox.writeTextFile({ path, content })),
  );

  // The outbound bridge works across Docker and Vercel without exposing CDP or a sandbox port.
  const origin = process.env["BROWSER_BRIDGE_ORIGIN"] ?? "http://host.docker.internal:2000";

  // The worker's stream socket (ADR 0047): `<endpoint>/ws`.
  const endpoint = new URL(
    publicRoutePath(`/eve/v1/browser-stream/${encodeURIComponent(session)}`),
    origin,
  ).href;

  const env: BrowserEnvironment = {
    COMP_BROWSER_STREAM_ENDPOINT: endpoint,
    COMP_BROWSER_TOKEN: registration.token,
    COMP_BROWSER_WORKER_VERSION: WORKER_VERSION,
    AGENT_BROWSER_SCREENSHOT_FORMAT: "jpeg",
    AGENT_BROWSER_SCREENSHOT_QUALITY: "55",
    AGENT_BROWSER_MAX_OUTPUT: "50000",
    AGENT_BROWSER_CONTENT_BOUNDARIES: "1",
    // Keep a profile only in this session's isolated sandbox.
    AGENT_BROWSER_PROFILE: "/workspace/.comp-browser/profile",
  };

  const proxy = process.env["BROWSER_PROXY_URL"];

  if (network === "device" && desktop) {
    env["COMP_BROWSER_RELAY_ENDPOINT"] = new URL(
      publicRoutePath(`/eve/v1/browser-relay/${encodeURIComponent(session)}`),
      origin,
    ).href;
    env["COMP_BROWSER_RELAY_LEASE"] = desktop.lease;

    if (mode === "native") env["COMP_BROWSER_NATIVE"] = "1";
  } else if (proxy) env["AGENT_BROWSER_PROXY"] = proxy;
  env["AGENT_BROWSER_ARGS"] =
    "--disable-blink-features=AutomationControlled,--disable-quic,--proxy-bypass-list=<-loopback>,--dns-prefetch-disable,--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

  await sandbox.spawn({ command: "bun /workspace/browser/worker.ts", env });
}

interface BrowserEnvironment {
  [key: string]: string;
  COMP_BROWSER_STREAM_ENDPOINT: string;
  COMP_BROWSER_TOKEN: string;
  COMP_BROWSER_WORKER_VERSION: string;
  AGENT_BROWSER_PROFILE: string;
}
