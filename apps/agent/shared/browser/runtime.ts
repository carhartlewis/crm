import { z } from "zod";
import type { ToolContext } from "eve/tools";
import { publicRoutePath } from "eve/channels";
import { crmCaller } from "../../agents/crm/agent/lib/crm-caller.ts";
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
import {
  wireSource,
  socketsSource,
  linkSource,
  streamSource,
} from "@crm/core/browser-relay/sources";
import { desktopRelay } from "./relay.ts";

export async function ensureBrowser(ctx: ToolContext) {
  const caller = crmCaller(ctx.session.auth.current);

  if (!caller?.workspaceId) throw new Error("A signed-in workspace member is required");
  const sandbox = await ctx.getSandbox();
  const ownerPath = ".crm-browser/owner.json";
  const savedOwner = await sandbox.readTextFile({ path: ownerPath });

  let savedNetwork: "device" | "cloud" | undefined;

  if (savedOwner) {
    const owner = z
      .object({
        userId: z.string(),
        workspaceId: z.string(),
        network: z.enum(["device", "cloud"]).optional(),
      })
      .parse(JSON.parse(savedOwner));

    savedNetwork = owner.network;

    if (owner.userId !== caller.userId || owner.workspaceId !== caller.workspaceId)
      throw new Error("This browser belongs to another member");
  }

  const existing = await browserRegistration(ctx.session.id);

  if (
    existing &&
    (existing.userId !== caller.userId || existing.workspaceId !== caller.workspaceId)
  )
    throw new Error("This browser belongs to another member");
  const desktop = await desktopRelay(ctx.session.id);
  const network = desktop || savedNetwork === "device" ? "device" : "cloud";

  if (network === "device" && (!desktop || desktop.updatedAt < Date.now() - 15000))
    throw new Error("Open this chat in the desktop app to reconnect the browser to your network.");
  const view = await readBrowserView(ctx.session.id);
  // The desktop shows the browser natively when it says it can (ADR 0049).
  const mode = network === "device" && desktop?.native ? "native" : "sandbox";

  if (
    existing &&
    view &&
    Date.now() - view.updatedAt < 45000 &&
    view.network === network &&
    view.mode === mode
  )
    return;

  if (!(await claimBrowserStartup(ctx.session.id))) return;

  const registration = await registerBrowser(ctx.session.id, caller.userId, caller.workspaceId);
  await sandbox.writeTextFile({
    path: ownerPath,
    content: JSON.stringify({ userId: caller.userId, workspaceId: caller.workspaceId, network }),
  });
  await sandbox.writeTextFile({ path: "browser/worker.ts", content: worker });
  await sandbox.writeTextFile({ path: "browser/relay-proxy.ts", content: proxySource });
  await sandbox.writeTextFile({ path: "browser/wire.ts", content: wireSource });
  await sandbox.writeTextFile({ path: "browser/sockets.ts", content: socketsSource });
  await sandbox.writeTextFile({ path: "browser/link.ts", content: linkSource });
  await sandbox.writeTextFile({ path: "browser/stream.ts", content: streamSource });
  // The outbound bridge works across Docker and Vercel without exposing CDP or a sandbox port.
  const origin = process.env["BROWSER_BRIDGE_ORIGIN"] ?? "http://host.docker.internal:2000";

  // The worker's stream socket (ADR 0047): `<endpoint>/ws`.
  const endpoint = new URL(
    publicRoutePath(`/eve/v1/browser-stream/${encodeURIComponent(ctx.session.id)}`),
    origin,
  ).href;

  const env: BrowserEnvironment = {
    CRM_BROWSER_STREAM_ENDPOINT: endpoint,
    CRM_BROWSER_TOKEN: registration.token,
    AGENT_BROWSER_SCREENSHOT_FORMAT: "jpeg",
    AGENT_BROWSER_SCREENSHOT_QUALITY: "55",
    AGENT_BROWSER_MAX_OUTPUT: "50000",
    AGENT_BROWSER_CONTENT_BOUNDARIES: "1",
    // Keep a profile only in this session's isolated sandbox.
    AGENT_BROWSER_PROFILE: "/workspace/.crm-browser/profile",
  };

  const proxy = process.env["BROWSER_PROXY_URL"];

  if (network === "device" && desktop) {
    env["CRM_BROWSER_RELAY_ENDPOINT"] = new URL(
      publicRoutePath(`/eve/v1/browser-relay/${encodeURIComponent(ctx.session.id)}`),
      origin,
    ).href;
    env["CRM_BROWSER_RELAY_LEASE"] = desktop.lease;

    if (mode === "native") env["CRM_BROWSER_NATIVE"] = "1";
  } else if (proxy) env["AGENT_BROWSER_PROXY"] = proxy;
  env["AGENT_BROWSER_ARGS"] =
    "--disable-blink-features=AutomationControlled,--disable-quic,--proxy-bypass-list=<-loopback>,--dns-prefetch-disable,--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

  await sandbox.spawn({ command: "bun /workspace/browser/worker.ts", env });
}

interface BrowserEnvironment {
  [key: string]: string;
  CRM_BROWSER_STREAM_ENDPOINT: string;
  CRM_BROWSER_TOKEN: string;
  AGENT_BROWSER_PROFILE: string;
}
