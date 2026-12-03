import { randomBytes } from "node:crypto";
import { Option, Schema } from "effect";
import { isSetupCommand } from "./debugger.ts";

/** One tab of a chat's native browser, as the CDP relay drives it: a webview's debugger. */
export interface BrowserTab {
  readonly id: string;
  url(): string;
  title(): string;
  /** Sends a page-level CDP command to the tab's debugger. */
  send(method: string, params: CdpParams | undefined): Promise<CdpParams>;
  /** Calls `listener` with the debugger's events until the returned function is called. */
  onEvent(listener: (method: string, params: CdpParams) => void): () => void;
  /** Detaches the tab's debugger until the next command (ADR 0050). */
  release?(): void;
}

/** A CDP message's params or result: a JSON object. */
export const CdpParams = Schema.Record(Schema.String, Schema.Json);

export type CdpParams = typeof CdpParams.Type;

/** A message this relay sends the driver. */
type CdpReply = { [key: string]: Schema.Json };

/** One command from the driver. */
const CdpCommand = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Number.check(Schema.isInt()),
    method: Schema.String,
    params: Schema.optional(CdpParams),
    sessionId: Schema.optional(Schema.String),
  }),
);

const decodeCommand = Schema.decodeUnknownOption(CdpCommand);

/** The fields of browser-level params the relay reads. */
const TargetParams = Schema.Struct({
  targetId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  discover: Schema.optional(Schema.Boolean),
});

const decodeTargetParams = (params: CdpParams) =>
  Option.getOrElse(Schema.decodeUnknownOption(TargetParams)(params), () => ({}));

/** A chat's tabs, and the browser-level actions the agent may take on them. */
export interface BrowserTabs {
  list(): readonly BrowserTab[];
  /** Opens a tab (the web app mounts its webview) and resolves once it can be driven. */
  create(url: string): Promise<BrowserTab>;
  close(id: string): void;
  activate(id: string): void;
  /** Calls `listener` when a tab opens, navigates or closes; returns the unsubscribe. */
  onChange(
    listener: (change: "created" | "changed" | "destroyed", tab: BrowserTab) => void,
  ): () => void;
}

/** Browser-level methods the relay answers itself; anything else outside a session is refused. */
const BROWSER_METHODS = new Set([
  "Browser.getVersion",
  "Target.setDiscoverTargets",
  "Target.getTargets",
  "Target.attachToTarget",
  "Target.detachFromTarget",
  "Target.createTarget",
  "Target.closeTarget",
  "Target.activateTarget",
  "Target.getTargetInfo",
  "Target.setAutoAttach",
]);

/**
 * Browser-level methods the agent can't use while the person has control: opening, closing or
 * switching tabs. In a tab it gets only setup commands then, which touch no page: its debugger
 * stays detached so the person's page is one nothing inspects (ADR 0050, amending ADR 0049).
 */
const CONTROLLED = new Set(["Target.createTarget", "Target.closeTarget", "Target.activateTarget"]);

export const USER_HAS_CONTROL = "The user has control. Their next message gives it back to you.";

/**
 * Never available to the agent: saving downloads or reading files on the person's machine, and
 * reaching past the tab to the browser or other targets.
 */
const REFUSED = new Set([
  "Browser.setDownloadBehavior",
  "Page.setDownloadBehavior",
  "DOM.setFileInputFiles",
  "Page.setInterceptFileChooserDialog",
  "Target.exposeDevToolsProtocol",
  "Target.attachToBrowserTarget",
  "Target.createBrowserContext",
  "Target.disposeBrowserContext",
  "Browser.close",
  "Browser.crash",
  "Storage.getCookies",
  "Network.getAllCookies",
  "SystemInfo.getProcessInfo",
  "Tracing.start",
  "IO.read",
]);

/**
 * Page-level methods with nothing to do for a webview: child targets aren't exposed, and the page
 * lays out at the size the person's pane gives it, never one the agent emulates.
 */
const SESSION_NO_OPS = new Set([
  "Target.setAutoAttach",
  "Target.setDiscoverTargets",
  "Emulation.setDeviceMetricsOverride",
  "Emulation.clearDeviceMetricsOverride",
  "Emulation.setVisibleSize",
  "Browser.setWindowBounds",
]);

/**
 * One CDP connection from the agent's browser driver (agent-browser over the relay, ADR 0049),
 * acting as a browser whose pages are a chat's webviews, as T3 Code's `CdpRelay` does. It answers
 * the browser-level methods agent-browser uses (`Browser.getVersion`, `Target.*` with flat
 * sessions) and passes page-level methods to the tab's debugger. Nothing else leaves: no browser
 * contexts, no closing the browser, no other chat's tabs.
 */
export function cdpConnection(
  tabs: BrowserTabs,
  send: (message: string) => void,
  version: { product: string; userAgent: string },
  /** Whether the person has control of this chat's browser. */
  userHasControl: () => boolean = () => false,
) {
  const sessions = new Map<string, { tab: BrowserTab; stop: () => void }>();
  let discovering = false;
  let closed = false;

  const reply = (value: CdpReply) => {
    if (!closed) send(JSON.stringify(value));
  };

  const find = (id: string | undefined) => tabs.list().find((tab) => tab.id === id);

  const targetInfo = (tab: BrowserTab) => ({
    targetId: tab.id,
    type: "page",
    title: tab.title(),
    url: tab.url(),
    attached: [...sessions.values()].some((session) => session.tab.id === tab.id),
    canAccessOpener: false,
    browserContextId: "comp",
  });

  const stopChanges = tabs.onChange((change, tab) => {
    if (change === "destroyed") {
      for (const [sessionId, session] of sessions)
        if (session.tab.id === tab.id) {
          session.stop();
          sessions.delete(sessionId);
          reply({ method: "Target.detachedFromTarget", params: { sessionId, targetId: tab.id } });
        }

      if (discovering) reply({ method: "Target.targetDestroyed", params: { targetId: tab.id } });

      return;
    }

    if (discovering)
      reply({
        method: change === "created" ? "Target.targetCreated" : "Target.targetInfoChanged",
        params: { targetInfo: targetInfo(tab) },
      });
  });

  function attach(tab: BrowserTab) {
    const sessionId = randomBytes(16).toString("hex").toUpperCase();
    const stop = tab.onEvent((method, params) => reply({ method, params, sessionId }));
    sessions.set(sessionId, { tab, stop });
    reply({
      method: "Target.attachedToTarget",
      params: { sessionId, targetInfo: targetInfo(tab), waitingForDebugger: false },
    });

    return sessionId;
  }

  /** Tabs to show the driver: at least one, so a fresh browser has a page to drive. */
  async function current() {
    const list = tabs.list();

    return list.length ? list : [await tabs.create("about:blank")];
  }

  async function browserMethod(method: string, raw: CdpParams): Promise<CdpReply> {
    const params: typeof TargetParams.Type = decodeTargetParams(raw);

    switch (method) {
      case "Browser.getVersion":
        return { protocolVersion: "1.3", ...version, jsVersion: "", revision: "" };

      case "Target.setDiscoverTargets": {
        discovering = params.discover === true;

        if (discovering)
          for (const tab of await current())
            reply({ method: "Target.targetCreated", params: { targetInfo: targetInfo(tab) } });

        return {};
      }

      case "Target.getTargets":
        return { targetInfos: (await current()).map(targetInfo) };

      case "Target.getTargetInfo": {
        const tab = find(params.targetId) ?? tabs.list()[0];

        if (!tab) throw new Error("No such target");

        return { targetInfo: targetInfo(tab) };
      }

      case "Target.attachToTarget": {
        const tab = find(params.targetId);

        if (!tab) throw new Error("No such target");

        return { sessionId: attach(tab) };
      }

      case "Target.detachFromTarget": {
        const sessionId = params.sessionId ?? "";

        sessions.get(sessionId)?.stop();
        sessions.delete(sessionId);

        return {};
      }

      case "Target.createTarget": {
        const tab = await tabs.create(params.url || "about:blank");

        return { targetId: tab.id };
      }

      case "Target.closeTarget": {
        const tab = find(params.targetId);

        if (tab) tabs.close(tab.id);

        return { success: Boolean(tab) };
      }

      case "Target.activateTarget": {
        const tab = find(params.targetId);

        if (tab) tabs.activate(tab.id);

        return {};
      }

      default:
        // Target.setAutoAttach on the browser: child targets aren't exposed.
        return {};
    }
  }

  /** Handles one CDP message from the driver. */
  async function message(line: string) {
    const parsed = decodeCommand(line);

    if (Option.isNone(parsed)) return;

    const { id, method, params = {}, sessionId } = parsed.value;

    try {
      if (REFUSED.has(method)) throw new Error(`${method} is not available`);

      if (CONTROLLED.has(method) && userHasControl()) throw new Error(USER_HAS_CONTROL);

      if (!sessionId) {
        if (!BROWSER_METHODS.has(method)) throw new Error(`${method} is not available`);

        reply({ id, result: await browserMethod(method, params) });

        return;
      }

      const session = sessions.get(sessionId);

      if (!session) throw new Error("No such session");

      if (SESSION_NO_OPS.has(method)) {
        reply({ id, result: {}, sessionId });

        return;
      }

      if (userHasControl() && !isSetupCommand(method)) throw new Error(USER_HAS_CONTROL);

      reply({ id, result: await session.tab.send(method, params), sessionId });
    } catch (error) {
      const failure = {
        id,
        error: { code: -32000, message: error instanceof Error ? error.message : "Failed" },
      };

      reply(sessionId ? { ...failure, sessionId } : failure);
    }
  }

  return {
    message,
    close() {
      closed = true;
      stopChanges();

      // The agent's driver went away: its tabs go back to having no debugger.
      for (const session of sessions.values()) {
        session.stop();
        session.tab.release?.();
      }

      sessions.clear();
    },
  };
}
