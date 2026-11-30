import { randomBytes } from "node:crypto";
import { encryptBrowserValue, decryptBrowserValue } from "./cipher.ts";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "redis";
import { z } from "zod";
import { browserCookie, browserView, type BrowserView } from "@crm/core/browser";

const registration = z.object({ userId: z.string(), workspaceId: z.string(), token: z.string() });

export type Registration = z.infer<typeof registration>;

const key = (session: string, part: string) => `crm:browser:${session}:${part}`;

function newClient() {
  return createClient({ url: process.env["REDIS_URL"] ?? "redis://localhost:56379" });
}

let connecting: Promise<ReturnType<typeof newClient>> | undefined;

export function browserRedis() {
  if (!connecting) {
    const client = newClient();
    client.on("error", () => {});
    connecting = client.connect().then(
      () => client,
      (error: Error) => {
        connecting = undefined;
        throw error;
      },
    );
  }

  return connecting;
}

function secret() {
  return process.env["AGENT_PROXY_SECRET"] ?? "";
}

function seal(value: Registration | BrowserView | BrowserCommand | z.infer<typeof commandResult>) {
  return encryptBrowserValue(JSON.stringify(value), secret());
}

function unseal<T>(value: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(decryptBrowserValue(value, secret())));
}

export async function claimBrowserStartup(session: string) {
  return (
    (await (await browserRedis()).set(key(session, "starting"), "1", { EX: 60, NX: true })) === "OK"
  );
}

export async function browserRegistration(session: string) {
  const raw = await (await browserRedis()).get(key(session, "registration"));

  return raw ? unseal(raw, registration) : null;
}

export async function registerBrowser(session: string, userId: string, workspaceId: string) {
  const value = { userId, workspaceId, token: randomBytes(32).toString("hex") };
  const redis = await browserRedis();
  await redis.set(key(session, "registration"), seal(value), { EX: 3600 });
  await redis.del(key(session, "commands"));

  return value;
}

export async function readBrowserView(session: string): Promise<BrowserView | null> {
  const raw = await (await browserRedis()).get(key(session, "view"));

  return raw ? unseal(raw, browserView) : null;
}

export async function writeBrowserView(session: string, view: BrowserView) {
  await (await browserRedis()).set(key(session, "view"), seal(view), { EX: 30 });
}

export const browserCommand = z.object({
  id: z.string(),
  expiresAt: z.number(),
  args: z.array(z.string()),
  cookies: z.array(browserCookie).optional(),
  owner: z.enum(["user", "agent"]).optional(),
  source: z.enum(["user", "agent"]),
});

export type BrowserCommand = z.infer<typeof browserCommand>;

export const commandResult = z.object({
  id: z.string(),
  ok: z.boolean(),
  output: z.string().max(100000),
});

export async function nextBrowserCommand(session: string) {
  const raw = await (await browserRedis()).lPop(key(session, "commands"));

  return raw ? unseal(raw, browserCommand) : null;
}

export async function completeBrowserCommand(
  session: string,
  result: z.infer<typeof commandResult>,
) {
  await (await browserRedis()).set(key(session, `result:${result.id}`), seal(result), { EX: 45 });
}

export async function sendBrowserCommand(
  session: string,
  command: Omit<BrowserCommand, "id" | "expiresAt">,
  signal?: AbortSignal,
) {
  const redis = await browserRedis();
  const id = randomBytes(16).toString("hex");
  const payload = seal({ ...command, id, expiresAt: Date.now() + 30000 });
  await redis
    .multi()
    .rPush(key(session, "commands"), payload)
    .expire(key(session, "commands"), 35)
    .exec();

  try {
    // Wait for this command only; each read depends on the preceding delay.
    /* oxlint-disable no-await-in-loop */
    for (let attempt = 0; attempt < 160; attempt++) {
      signal?.throwIfAborted();
      const raw = await redis.getDel(key(session, `result:${id}`));

      if (raw) {
        const result = unseal(raw, commandResult);

        if (!result.ok) throw new Error(result.output);

        return result.output;
      }

      await delay(250, undefined, signal ? { signal } : undefined);
    }

    /* oxlint-enable no-await-in-loop */
    throw new Error("The browser did not respond. Ask the agent to reopen it before retrying.");
  } finally {
    // Cancellation must remove an action that the sandbox has not claimed yet.
    await redis.lRem(key(session, "commands"), 1, payload);
  }
}
