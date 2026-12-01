import type { CdpParams } from "./cdp.ts";

/** The part of Electron's `webContents.debugger` the tab driver uses. */
export interface PageDebugger {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  detach(): void;
  sendCommand(method: string, params?: CdpParams): Promise<CdpParams>;
}

/**
 * Commands a page could notice (ADR 0050): with `Runtime.enable` every `console` call serializes
 * its arguments for the debugger, which runs the page's getters; with `Debugger.enable` a
 * `debugger` statement pauses. agent-browser needs neither: it evaluates in the default context
 * and resolves nodes by backend id. They are answered and never sent.
 */
const HIDDEN = new Set(["Runtime.enable", "Debugger.enable"]);

const SETUP = new Set(["Page.setLifecycleEventsEnabled", "Runtime.runIfWaitingForDebugger"]);

/**
 * Commands that set a session up rather than read or act on the page: `*.enable` and a few
 * switches. A driver records them and sends them once it attaches, so connecting to a browser
 * (agent-browser enables domains on every tab) touches no page.
 */
export const isSetupCommand = (method: string) => method.endsWith(".enable") || SETUP.has(method);

/**
 * A tab's debugger, attached only while the agent works in the tab (ADR 0050): a tab the person
 * browses, or one they took control of, has none, as in their own Chrome. The first command that
 * reads or acts on the page attaches it and replays the session's setup; `release` detaches it.
 */
export function lazyDebugger(cdp: PageDebugger) {
  const setup = new Map<string, CdpParams | undefined>();
  let attaching: Promise<void> | undefined;

  async function attach() {
    cdp.attach("1.3");
    // A tab the agent drives behind another keeps rendering, as T3 Code does. The page runs
    // commands in the order they're sent, so the setup replays in order.
    await Promise.all(
      [["Emulation.setFocusEmulationEnabled", { enabled: true }] as const, ...setup].map(
        ([method, params]) => cdp.sendCommand(method, params).catch(() => undefined),
      ),
    );
  }

  function detach() {
    if (cdp.isAttached()) cdp.detach();
  }

  function ensure() {
    if (attaching) return attaching;

    if (cdp.isAttached()) return Promise.resolve();

    attaching = attach().finally(() => {
      attaching = undefined;
    });

    return attaching;
  }

  return {
    async send(method: string, params?: CdpParams): Promise<CdpParams> {
      if (HIDDEN.has(method)) return {};

      if (isSetupCommand(method)) {
        setup.set(method, params);

        return cdp.isAttached() ? cdp.sendCommand(method, params) : {};
      }

      if (method.endsWith(".disable")) {
        setup.delete(method.replace(/disable$/, "enable"));

        if (!cdp.isAttached()) return {};
      }

      await ensure();

      return cdp.sendCommand(method, params);
    },
    /** Detaches the debugger; the next command attaches it again. */
    release() {
      if (attaching) void attaching.then(detach);
      else detach();
    },
  };
}
