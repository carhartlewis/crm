import { createHmac } from "node:crypto";
import { z } from "zod";

const connection = z.object({ ok: z.literal(true), url: z.url().startsWith("wss://") });

const envelope = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("events_api"),
    envelope_id: z.string(),
    payload: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("interactive"),
    envelope_id: z.string(),
    payload: z.record(z.string(), z.unknown()),
  }),
  z.object({ type: z.literal("disconnect") }),
  z.object({ type: z.literal("hello") }),
]);

// Only local development uses Socket Mode. The authenticated Slack socket replaces a public
// webhook, and the loopback hop still goes through Eve's ordinary Slack signature verifier.
async function listen(appToken: string, secret: string) {
  const response = await fetch("https://slack.com/api/apps.connections.open", {
    method: "POST",
    headers: { authorization: "Bearer " + appToken },
  });

  const { url } = connection.parse(await response.json());
  const socket = new WebSocket(url);
  socket.addEventListener("message", async (event: MessageEvent<string>) => {
    try {
      const message = envelope.parse(JSON.parse(event.data));

      if (message.type === "hello") {
        console.info("Comp AI connected to Slack Socket Mode");

        return;
      }

      if (message.type === "disconnect") {
        socket.close();

        return;
      }

      const interactive = message.type === "interactive";
      const payload = JSON.stringify(message.payload);
      const body = interactive ? new URLSearchParams({ payload }).toString() : payload;
      const ts = String(Math.floor(Date.now() / 1000));

      const signature = createHmac("sha256", secret)
        .update("v0:" + ts + ":" + body)
        .digest("hex");

      const delivered = await fetch("http://127.0.0.1:2000/eve/v1/slack", {
        method: "POST",
        body,
        signal: AbortSignal.timeout(2500),
        headers: {
          "content-type": interactive ? "application/x-www-form-urlencoded" : "application/json",
          "x-slack-request-timestamp": ts,
          "x-slack-signature": "v0=" + signature,
        },
      });

      if (delivered.ok && socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ envelope_id: message.envelope_id }));
      else console.warn("Comp AI Slack delivery failed", delivered.status);
    } catch {
      console.warn("Comp AI could not handle a Slack envelope");
    }
  });
  await new Promise<void>((resolve) =>
    socket.addEventListener("close", () => resolve(), { once: true }),
  );
}

const token = process.env["SLACK_APP_TOKEN"];
const secret = process.env["SLACK_SIGNING_SECRET"];

if (token && secret) {
  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- only one socket may consume this app's events.
      await listen(token, secret);
    } catch {
      console.warn("Could not open Comp AI Slack socket");
    }

    // oxlint-disable-next-line no-await-in-loop -- reconnect after the previous socket closes.
    await Bun.sleep(3000);
  }
}
