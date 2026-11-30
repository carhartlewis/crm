import { timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { defineChannel, GET, POST } from "eve/channels";
import { z } from "zod";
import { browserAction, browserView } from "@crm/core/browser";
import { crmProxy } from "../../../../shared/crm-auth.ts";
import { crmCaller } from "../lib/crm-caller.ts";
import {
  browserRegistration,
  readBrowserView,
  writeBrowserView,
  nextBrowserCommand,
  completeBrowserCommand,
  commandResult,
  sendBrowserCommand,
} from "../../../../shared/browser/broker.ts";
import { viewerCommand } from "../../../../shared/browser/actions.ts";

import { relayPacket } from "@crm/core/browser-relay";
import {
  desktopRelay,
  touchDesktopRelay,
  exchangeRelay,
} from "../../../../shared/browser/relay.ts";

const exchange = z.object({ view: browserView, result: commandResult.optional() });
const auth = crmProxy(process.env["AGENT_PROXY_SECRET"]);
const noStore = { "cache-control": "no-store" };

async function canView(request: Request, session: string) {
  const caller = crmCaller(await auth(request));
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

export default defineChannel({
  routes: [
    POST("/eve/v1/browser/:sessionId/relay", async (request, { params }) => {
      const caller = crmCaller(await auth(request));

      if (!caller?.workspaceId) return new Response(null, { status: 401 });
      const session = params.sessionId ?? "";

      try {
        const packet = relayPacket.parse(await body(request, 200000));
        const current = await desktopRelay(session);

        if (
          current &&
          (current.userId !== caller.userId ||
            current.workspaceId !== caller.workspaceId ||
            (current.lease !== packet.lease && current.updatedAt > Date.now() - 15000))
        )
          return new Response(null, { status: 409 });
        const response = await exchangeRelay(session, "desktop", packet);
        await touchDesktopRelay(session, {
          lease: packet.lease,
          userId: caller.userId,
          workspaceId: caller.workspaceId,
          updatedAt: Date.now(),
        });

        return Response.json(response, { headers: noStore });
      } catch {
        return new Response("Desktop relay unavailable", { status: 409, headers: noStore });
      }
    }),
    POST("/eve/v1/browser-relay/:sessionId", async (request, { params }) => {
      const session = params.sessionId ?? "";
      const registration = await browserRegistration(session);
      const actual = Buffer.from(request.headers.get("authorization") ?? "");
      const expected = Buffer.from(`Bearer ${registration?.token ?? ""}`);

      if (!registration || actual.length !== expected.length || !timingSafeEqual(actual, expected))
        return new Response(null, { status: 401 });

      try {
        const packet = relayPacket.parse(await body(request, 200000));
        const desktop = await desktopRelay(session);

        if (
          !desktop ||
          desktop.updatedAt < Date.now() - 15000 ||
          desktop.userId !== registration.userId ||
          desktop.workspaceId !== registration.workspaceId
        )
          return new Response(null, { status: 409 });

        if (desktop.lease !== packet.lease)
          return Response.json({ lease: desktop.lease }, { status: 409, headers: noStore });

        return Response.json(await exchangeRelay(session, "sandbox", packet), { headers: noStore });
      } catch {
        return new Response("Browser relay unavailable", { status: 400, headers: noStore });
      }
    }),
    POST("/eve/v1/browser-bridge/:sessionId", async (request, { params }) => {
      const registration = await browserRegistration(params.sessionId ?? "");
      const actual = Buffer.from(request.headers.get("authorization") ?? "");
      const expected = Buffer.from(`Bearer ${registration?.token ?? ""}`);

      if (!registration || actual.length !== expected.length || !timingSafeEqual(actual, expected))
        return new Response(null, { status: 401 });

      try {
        const data = exchange.parse(await body(request, 4_000_000));
        const desktop = await desktopRelay(params.sessionId ?? "");
        await writeBrowserView(params.sessionId ?? "", {
          ...data.view,
          networkConnected:
            data.view.network !== "device" ||
            (data.view.networkConnected &&
              Boolean(desktop && desktop.updatedAt > Date.now() - 15000)),
          updatedAt: Date.now(),
        });

        if (data.result) await completeBrowserCommand(params.sessionId ?? "", data.result);

        return Response.json(await nextBrowserCommand(params.sessionId ?? ""), {
          headers: noStore,
        });
      } catch {
        return new Response("Invalid browser update", { status: 400 });
      }
    }),
    POST("/eve/v1/browser/:sessionId/action", async (request, { params }) => {
      if (!(await canView(request, params.sessionId ?? "")))
        return new Response(null, { status: 404 });

      try {
        const action = browserAction.parse(await body(request, 1_000_000));

        const output = await sendBrowserCommand(
          params.sessionId ?? "",
          viewerCommand(action),
          request.signal,
        );

        return Response.json({ output }, { headers: noStore });
      } catch {
        return Response.json(
          {
            error:
              "The browser action failed. Check that you have control and the browser is connected.",
          },
          { status: 400, headers: noStore },
        );
      }
    }),
    GET("/eve/v1/browser/:sessionId/stream", async (request, { params }) => {
      if (!(await canView(request, params.sessionId ?? "")))
        return new Response(null, { status: 404 });
      const abort = new AbortController();
      const signal = AbortSignal.any([request.signal, abort.signal]);
      const encoder = new TextEncoder();
      let last = 0;
      const expiresAt = Date.now() + 60000;

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            if (
              signal.aborted ||
              Date.now() > expiresAt ||
              !(await canView(request, params.sessionId ?? ""))
            ) {
              controller.close();

              return;
            }

            const view = await readBrowserView(params.sessionId ?? "");

            if (!view) {
              controller.enqueue(encoder.encode('data: {"connected":false}\n\n'));
              controller.close();

              return;
            }

            if (view.updatedAt !== last) {
              last = view.updatedAt;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(view)}\n\n`));
            } else controller.enqueue(encoder.encode(": heartbeat\n\n"));
            await delay(750, undefined, { signal });
          } catch {
            controller.close();
          }
        },
        cancel() {
          abort.abort();
        },
      });

      return new Response(stream, {
        headers: { ...noStore, "content-type": "text/event-stream", "x-accel-buffering": "no" },
      });
    }),
  ],
});
