import { timingSafeEqual } from "node:crypto";
import { defineChannel, POST, WS } from "eve/channels";
import { z } from "zod";
import { browserAction } from "@comp/core/browser";
import type { BrowserState } from "@comp/core/browser-stream";
import { redisBus } from "../../../../shared/browser/bus.ts";
import {
  viewerSocketServer,
  workerSocketServer,
  type HubPeer,
  type HubStore,
} from "../../../../shared/browser/view-hub.ts";
import { compProxy } from "../../../../shared/comp-auth.ts";
import { compCaller } from "../lib/comp-caller.ts";
import {
  browserRegistration,
  readBrowserView,
  writeBrowserView,
  nextBrowserCommand,
  completeBrowserCommand,
  sendBrowserCommand,
  BrowserCommandError,
  type Registration,
} from "../../../../shared/browser/broker.ts";
import { viewerCommand } from "../../../../shared/browser/actions.ts";

import {
  RELAY_BODY_BYTES,
  RELAY_STALE_MS,
  RELAY_CLOSE,
  RelayCongested,
  relayDown,
  relayUp,
} from "@comp/core/browser-relay";
import {
  desktopRelay,
  touchDesktopRelay,
  redisRelayStore,
  sandboxMayUse,
  waitForDown,
} from "../../../../shared/browser/relay.ts";
import {
  relaySocketServer,
  type RelayAdmission,
  type RelayPeer,
} from "../../../../shared/browser/relay-socket.ts";

const auth = compProxy(process.env["AGENT_PROXY_SECRET"]);
const noStore = { "cache-control": "no-store" };

/** A socket message as text (JSON starts with "{") or as a binary frame. */
function socketData(message: { uint8Array(): Uint8Array; text(): string }) {
  const bytes = message.uint8Array();

  return bytes[0] === 0x7b ? message.text() : bytes;
}

/** The session's state and command queue, as the stream sockets use them. */
function hubStore(session: string): HubStore {
  return {
    readState: () => readBrowserView(session),
    async writeState(state: BrowserState) {
      // Device egress counts as connected only while the desktop's relay is.
      const desktop = state.network === "device" ? await desktopRelay(session) : null;

      const stored = {
        ...state,
        networkConnected:
          state.network !== "device" ||
          (state.networkConnected &&
            Boolean(desktop && desktop.updatedAt > Date.now() - RELAY_STALE_MS)),
        updatedAt: Date.now(),
      };

      await writeBrowserView(session, stored);

      return stored;
    },
    nextCommand: () => nextBrowserCommand(session),
    completeCommand: (result) => completeBrowserCommand(session, result),
  };
}

async function canView(request: Request, session: string) {
  const caller = compCaller(await auth(request));
  const registration = await browserRegistration(session);

  return Boolean(
    caller &&
      registration &&
      caller.userId === registration.userId &&
      caller.workspaceId === registration.workspaceId,
  );
}

async function body(request: Request, limit: number) {
  const reader = request.body?.getReader();

  if (!reader) throw new Error("Missing body");
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    // Read a bounded request incrementally; the next chunk depends on the previous read.
    /* oxlint-disable no-await-in-loop */
    while (true) {
      const part = await reader.read();

      if (part.done) break;
      size += part.value.length;

      if (size > limit) {
        await reader.cancel();
        throw new Error("Body too large");
      }

      chunks.push(part.value);
    }

    /* oxlint-enable no-await-in-loop */
    return JSON.parse(Buffer.concat(chunks).toString());
  } finally {
    reader.releaseLock();
  }
}

function relayFailure(congested: boolean, message: string) {
  // The other side hasn't caught up: the client retries the same batch shortly.
  if (congested)
    return new Response("Browser relay is congested", { status: 429, headers: noStore });

  return new Response(message, { status: 409, headers: noStore });
}

/**
 * The desktop's claim on a session's relay. A connection that says hello takes over another
 * desktop's lease; otherwise a live lease from another desktop is refused. The stored lease is
 * rewritten at most every 5 s.
 */
async function desktopLease(
  session: string,
  caller: { userId: string; workspaceId: string },
  packet: { lease: string; hello?: true | undefined },
  /** Whether the desktop shows the browser natively; an uplink doesn't say, and keeps it. */
  native?: boolean,
) {
  const current = await desktopRelay(session);
  const takeover = packet.hello === true;

  if (
    current &&
    (current.userId !== caller.userId ||
      current.workspaceId !== caller.workspaceId ||
      (current.lease !== packet.lease &&
        !takeover &&
        current.updatedAt > Date.now() - RELAY_STALE_MS))
  )
    return new Response(null, { status: 409 });

  const value = () => ({
    lease: packet.lease,
    userId: caller.userId,
    workspaceId: caller.workspaceId,
    updatedAt: Date.now(),
    native: native ?? current?.native ?? false,
  });

  if (
    takeover ||
    !current ||
    current.lease !== packet.lease ||
    (native !== undefined && current.native !== native) ||
    current.updatedAt < Date.now() - 5000
  )
    await touchDesktopRelay(session, value(), takeover, current);

  return { heartbeat: () => touchDesktopRelay(session, value()) };
}

/** The session's browser registration, when the request carries its token. */
async function sandboxToken(request: Request, session: string) {
  const registration = await browserRegistration(session);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${registration?.token ?? ""}`);

  return registration && actual.length === expected.length && timingSafeEqual(actual, expected)
    ? registration
    : null;
}

/** Refuses a sandbox relay request without a live desktop on the same lease. */
async function sandboxLease(registration: Registration, session: string, lease: string) {
  const desktop = await desktopRelay(session);

  if (
    !desktop ||
    desktop.updatedAt < Date.now() - RELAY_STALE_MS ||
    desktop.userId !== registration.userId ||
    desktop.workspaceId !== registration.workspaceId
  )
    return new Response(null, { status: 409 });

  if (desktop.lease !== lease)
    return Response.json({ lease: desktop.lease }, { status: 409, headers: noStore });

  return null;
}

/** A refused lease as a WebSocket close: the desktop's new lease when it reconnected. */
async function admission(refused: Response | null): Promise<RelayAdmission> {
  if (!refused) return { ok: true };

  const named = z.object({ lease: z.string() }).safeParse(await refused.json().catch(() => null));

  if (!named.success) return { ok: false, code: RELAY_CLOSE.conflict };

  return { ok: false, code: RELAY_CLOSE.conflict, lease: named.data.lease };
}

/** Starts the relay server for a peer once its upgrade was authorized. */
function relayHooks(
  authorize: (
    request: Request,
  ) => Promise<Omit<Parameters<typeof relaySocketServer>[1], "store"> | null>,
) {
  let options: Omit<Parameters<typeof relaySocketServer>[1], "store"> | null = null;
  let server: ReturnType<typeof relaySocketServer> | undefined;

  return {
    async upgrade(request: Request) {
      options = await authorize(request).catch(() => null);

      return options ? undefined : new Response(null, { status: 401 });
    },
    open(peer: RelayPeer) {
      if (!options) {
        peer.close(RELAY_CLOSE.unauthorized, "unauthorized");

        return;
      }

      server = relaySocketServer(peer, { ...options, store: redisRelayStore });
    },
    async message(_peer: RelayPeer, message: { text(): string }) {
      await server?.message(message.text());
    },
    close() {
      server?.close();
    },
  };
}

export default defineChannel({
  routes: [
    POST("/eve/v1/browser/:sessionId/relay/up", async (request, { params }) => {
      const session = params.sessionId ?? "";

      try {
        const caller = compCaller(await auth(request));
        const workspaceId = caller?.workspaceId;

        if (!caller || !workspaceId) return new Response(null, { status: 401 });
        const packet = relayUp.parse(await body(request, RELAY_BODY_BYTES));
        const lease = await desktopLease(session, { userId: caller.userId, workspaceId }, packet);

        if (lease instanceof Response) return lease;

        return Response.json(await redisRelayStore.up(session, "desktop", packet), {
          headers: noStore,
        });
      } catch (error) {
        return relayFailure(error instanceof RelayCongested, "Desktop relay unavailable");
      }
    }),
    POST("/eve/v1/browser/:sessionId/relay/down", async (request, { params }) => {
      const session = params.sessionId ?? "";

      try {
        const caller = compCaller(await auth(request));
        const workspaceId = caller?.workspaceId;

        if (!caller || !workspaceId) return new Response(null, { status: 401 });
        const packet = relayDown.parse(await body(request, RELAY_BODY_BYTES));

        const lease = await desktopLease(
          session,
          { userId: caller.userId, workspaceId },
          packet,
          packet.native === true,
        );

        if (lease instanceof Response) return lease;
        // Keep the desktop fresh while the downlink waits, so the sandbox keeps routing to it.
        const heartbeat = setInterval(() => void lease.heartbeat().catch(() => undefined), 5000);

        try {
          // A new connection registers at once: a send waits for it before the turn starts.
          const answer = packet.hello
            ? await redisRelayStore.down(session, "desktop", packet)
            : await waitForDown(redisRelayStore, session, "desktop", packet, request.signal);

          // A view the worker wrote in the last 30 s means the browser runs; a bad one is no view.
          const browser = Boolean(await readBrowserView(session).catch(() => null));
          const rotate = await redisRelayStore.rotating(session, packet.lease);

          return Response.json({ ...answer, browser, rotate }, { headers: noStore });
        } finally {
          clearInterval(heartbeat);
        }
      } catch (error) {
        return relayFailure(error instanceof RelayCongested, "Desktop relay unavailable");
      }
    }),
    // The desktop's relay socket, through the API (ADR 0045), which forwards the caller's headers.
    WS("/eve/v1/browser/:sessionId/relay/ws", (_request, { params }) => {
      const session = params.sessionId ?? "";

      return relayHooks(async (request) => {
        const caller = compCaller(await auth(request));
        const workspaceId = caller?.workspaceId;

        if (!caller || !workspaceId) return null;
        const owner = { userId: caller.userId, workspaceId };

        return {
          session,
          side: "desktop",
          admit: async (claim) => {
            const lease = await desktopLease(session, owner, claim, claim.native === true);

            return admission(lease instanceof Response ? lease : null);
          },
          extras: async (lease) => ({
            browser: Boolean(await readBrowserView(session).catch(() => null)),
            rotate: await redisRelayStore.rotating(session, lease),
          }),
        };
      });
    }),
    // The sandbox proxy's relay socket, with the browser's scoped token.
    WS("/eve/v1/browser-relay/:sessionId/ws", (_request, { params }) => {
      const session = params.sessionId ?? "";

      return relayHooks(async (request) => {
        const registration = await sandboxToken(request, session);

        if (!registration) return null;

        return {
          session,
          side: "sandbox",
          admit: async (claim) => {
            const current = await sandboxToken(request, session);

            if (!current) return { ok: false, code: RELAY_CLOSE.unauthorized };

            const refused = await sandboxLease(current, session, claim.lease);

            if (refused) return admission(refused);

            return (await sandboxMayUse(redisRelayStore, session, claim))
              ? { ok: true }
              : { ok: false, code: RELAY_CLOSE.conflict };
          },
        };
      });
    }),
    POST("/eve/v1/browser-relay/:sessionId/up", async (request, { params }) => {
      const session = params.sessionId ?? "";

      try {
        const registration = await sandboxToken(request, session);

        if (!registration) return new Response(null, { status: 401 });
        const packet = relayUp.parse(await body(request, RELAY_BODY_BYTES));
        const refused = await sandboxLease(registration, session, packet.lease);

        if (refused) return refused;

        // A restarted worker's fresh wire waits for the desktop's new lease.
        if (!(await sandboxMayUse(redisRelayStore, session, packet)))
          return new Response(null, { status: 409, headers: noStore });

        return Response.json(await redisRelayStore.up(session, "sandbox", packet), {
          headers: noStore,
        });
      } catch (error) {
        return relayFailure(error instanceof RelayCongested, "Browser relay unavailable");
      }
    }),
    POST("/eve/v1/browser-relay/:sessionId/down", async (request, { params }) => {
      const session = params.sessionId ?? "";

      try {
        const registration = await sandboxToken(request, session);

        if (!registration) return new Response(null, { status: 401 });
        const packet = relayDown.parse(await body(request, RELAY_BODY_BYTES));
        const refused = await sandboxLease(registration, session, packet.lease);

        if (refused) return refused;

        // A restarted worker's fresh wire waits for the desktop's new lease.
        if (!(await sandboxMayUse(redisRelayStore, session, packet)))
          return new Response(null, { status: 409, headers: noStore });

        // A new wire answers at once, so the proxy accepts connections without a hold.
        return Response.json(
          packet.hello
            ? await redisRelayStore.down(session, "sandbox", packet)
            : await waitForDown(redisRelayStore, session, "sandbox", packet, request.signal),
          { headers: noStore },
        );
      } catch (error) {
        return relayFailure(error instanceof RelayCongested, "Browser relay unavailable");
      }
    }),
    // The sandbox worker's stream socket (ADR 0047): frames, state, results and pointers in;
    // commands, the panes' input, acks and settings out.
    WS("/eve/v1/browser-stream/:sessionId/ws", (_request, { params }) => {
      const session = params.sessionId ?? "";
      let authorized = false;
      let server: ReturnType<typeof workerSocketServer> | undefined;

      return {
        // Accepted either way: a refused worker hears close 4401 and stops, which a refused
        // handshake can't tell it.
        async upgrade(request: Request) {
          authorized = Boolean(await sandboxToken(request, session).catch(() => null));
        },
        async open(peer: HubPeer) {
          if (!authorized) {
            peer.close(RELAY_CLOSE.unauthorized, "unauthorized");

            return;
          }

          server = workerSocketServer(peer, { session, bus: redisBus, store: hubStore(session) });
          await server.start().catch(() => peer.close(1011, "relay error"));
        },
        async message(_peer: HubPeer, message: { uint8Array(): Uint8Array; text(): string }) {
          await server?.message(socketData(message)).catch(() => undefined);
        },
        close() {
          server?.close();
        },
      };
    }),
    // A pane's view socket, through the API with a ticket: the state, then frames one at a time.
    WS("/eve/v1/browser/:sessionId/view/ws", (_request, { params }) => {
      const session = params.sessionId ?? "";
      let authorized = false;
      let server: ReturnType<typeof viewerSocketServer> | undefined;

      return {
        async upgrade(request: Request) {
          authorized = await canView(request, session).catch(() => false);

          return authorized ? undefined : new Response(null, { status: 401 });
        },
        async open(peer: HubPeer) {
          if (!authorized) {
            peer.close(RELAY_CLOSE.unauthorized, "unauthorized");

            return;
          }

          server = viewerSocketServer(peer, { session, bus: redisBus, store: hubStore(session) });
          await server.start().catch(() => peer.close(1011, "relay error"));
        },
        async message(_peer: HubPeer, message: { uint8Array(): Uint8Array; text(): string }) {
          await server?.message(socketData(message)).catch(() => undefined);
        },
        close() {
          server?.close();
        },
      };
    }),
    POST("/eve/v1/browser/:sessionId/action", async (request, { params }) => {
      if (!(await canView(request, params.sessionId ?? "")))
        return new Response(null, { status: 404 });

      // A whole browser profile's cookies can run to a few megabytes.
      const action = browserAction.safeParse(await body(request, 8_000_000).catch(() => null));

      if (!action.success)
        return Response.json(
          { error: "That browser action is not allowed." },
          { status: 400, headers: noStore },
        );

      try {
        const output = await sendBrowserCommand(
          params.sessionId ?? "",
          viewerCommand(action.data),
          request.signal,
        );

        return Response.json({ output }, { headers: noStore });
      } catch (error) {
        return Response.json(
          {
            error:
              error instanceof BrowserCommandError
                ? error.message
                : "The browser action failed. Try again.",
          },
          { status: 409, headers: noStore },
        );
      }
    }),
  ],
});
