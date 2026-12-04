import { randomBytes } from "node:crypto";
import { encryptBrowserValue, decryptBrowserValue } from "./cipher.ts";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "redis";
import { z } from "zod";
import {
  browserCommand,
  browserState,
  commandResult,
  type BrowserCommand,
  type BrowserState,
  type CommandResult,
} from "@comp/core/browser-stream";
import {
  COMMAND_WAKE,
  commandResultChannel,
  jsonMessage,
  redisBus,
  toWorker,
  type BrowserBus,
} from "./bus.ts";

export { browserCommand, commandResult, type BrowserCommand };

const registration = z.object({ userId: z.string(), workspaceId: z.string(), token: z.string() });

export type Registration = z.infer<typeof registration>;

const key = (session: string, part: string) => `comp:browser:${session}:${part}`;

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

function seal(value: Registration | BrowserState | BrowserCommand | CommandResult) {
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

/** The browser's state without its pixels, refreshed by the worker; gone 30 s after it stops. */
export async function readBrowserView(session: string): Promise<BrowserState | null> {
  const raw = await (await browserRedis()).get(key(session, "view"));

  return raw ? unseal(raw, browserState) : null;
}

export async function writeBrowserView(session: string, view: BrowserState) {
  await (await browserRedis()).set(key(session, "view"), seal(view), { EX: 30 });
}

export async function nextBrowserCommand(session: string) {
  const raw = await (await browserRedis()).lPop(key(session, "commands"));

  return raw ? unseal(raw, browserCommand) : null;
}

export async function completeBrowserCommand(session: string, result: CommandResult) {
  await (await browserRedis()).set(key(session, `result:${result.id}`), seal(result), { EX: 45 });
}

/** Puts a command on the queue and wakes the worker's socket, which sends it on at once. */
async function enqueue(session: string, payload: string, bus: BrowserBus) {
  await (await browserRedis())
    .multi()
    .rPush(key(session, "commands"), payload)
    .expire(key(session, "commands"), 35)
    .exec();
  await bus.publish(toWorker(session), jsonMessage(COMMAND_WAKE));
}

/** Queues a command without waiting for its result, for a change that needs no answer. */
export async function queueBrowserCommand(
  session: string,
  command: Omit<BrowserCommand, "id" | "expiresAt">,
  bus: BrowserBus = redisBus,
) {
  const id = randomBytes(16).toString("hex");

  await enqueue(session, seal({ ...command, id, expiresAt: Date.now() + 30000 }), bus);
}

/** A failure reported by the sandbox worker, safe to show the person. */
export class BrowserCommandError extends Error {}

/** How long a command may take, including the worker picking it up. */
const COMMAND_TIMEOUT_MS = 40000;

/** Each further step of an agent's call may take this much longer (ADR 0052). */
const STEP_TIMEOUT_MS = 20000;

/**
 * Sends a command and waits for its result: woken by the worker's answer on the bus, with a
 * read every second in case a wake is lost. The subscription and the queue write go out
 * together, and the first read waits for a wake, since the worker can't have answered yet.
 */
export async function sendBrowserCommand(
  session: string,
  command: Omit<BrowserCommand, "id" | "expiresAt">,
  signal?: AbortSignal,
  bus: BrowserBus = redisBus,
  /** How long to wait for the answer, for a command that waits on purpose (a sign-in). */
  waitMs?: number,
) {
  const redis = await browserRedis();
  const id = randomBytes(16).toString("hex");
  const payload = seal({ ...command, id, expiresAt: Date.now() + 30000 });
  let woken = false;
  let wake: (() => void) | undefined;
  let answered = false;

  const [subscribed, queued] = await Promise.allSettled([
    bus.subscribe(commandResultChannel(session, id), () => {
      woken = true;
      wake?.();
    }),
    redis
      .multi()
      .rPush(key(session, "commands"), payload)
      .expire(key(session, "commands"), 35)
      .exec(),
  ]);

  const stop = subscribed.status === "fulfilled" ? subscribed.value : () => undefined;

  try {
    if (subscribed.status === "rejected") throw subscribed.reason;

    if (queued.status === "rejected") throw queued.reason;

    await bus.publish(toWorker(session), jsonMessage(COMMAND_WAKE));

    const deadline =
      Date.now() +
      COMMAND_TIMEOUT_MS +
      (waitMs ?? ((command.steps?.length ?? 1) - 1) * STEP_TIMEOUT_MS);

    /* oxlint-disable no-await-in-loop -- each read follows the last wake */
    while (Date.now() < deadline) {
      signal?.throwIfAborted();

      if (!woken) {
        const { promise, resolve } = Promise.withResolvers<void>();
        wake = resolve;
        await Promise.race([promise, delay(1000, undefined, signal ? { signal } : undefined)]);
      }

      woken = false;
      const raw = await redis.getDel(key(session, `result:${id}`));

      if (raw) {
        answered = true;
        const result = unseal(raw, commandResult);

        if (!result.ok) throw new BrowserCommandError(result.output);

        return result.output;
      }
    }
    /* oxlint-enable no-await-in-loop */

    throw new BrowserCommandError(
      "The browser did not respond. Ask the agent to reopen it before retrying.",
    );
  } finally {
    stop();

    // Cancellation must remove an action that the sandbox has not claimed yet; an answered one
    // was claimed.
    if (!answered) await redis.lRem(key(session, "commands"), 1, payload);
  }
}
