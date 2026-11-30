// Runs only inside the Eve sandbox, with its own browser and no CRM credentials.
import { startRelayProxy } from "./relay-proxy.ts";
import { z } from "zod";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const commandSchema = z.object({
  id: z.string(),
  expiresAt: z.number(),
  args: z.array(z.string()),
  source: z.enum(["user", "agent"]),
  owner: z.enum(["user", "agent"]).optional(),
  cookies: z.array(z.record(z.string(), z.json())).optional(),
});

type Command = z.infer<typeof commandSchema>;

const tabResponse = z.object({
  data: z.object({
    tabs: z.array(
      z.object({ tabId: z.string(), title: z.string(), url: z.string(), active: z.boolean() }),
    ),
  }),
});

const endpoint = process.env["CRM_BROWSER_ENDPOINT"];
const token = process.env["CRM_BROWSER_TOKEN"];

if (!endpoint || !token) throw new Error("Browser transport is not configured");

const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
let owner: "user" | "agent" = "agent";
let image: string | null = null;
let result: { id: string; ok: boolean; output: string } | undefined;
let tabs: { id: string; title: string; url: string; active: boolean }[] = [];

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "agent-browser",
      ["--session", process.env["CRM_BROWSER_SESSION"] ?? "crm", "--json", ...args],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    child.stderr.resume();
    let output = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), 28000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (output.length < 100000) output += chunk.toString();
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new Error("Browser command could not start"));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);

      if (code !== 0) reject(new Error("Browser action failed. Refresh the page and try again."));
      else resolve(output.slice(0, 100000));
    });
  });
}

async function execute(command: Command) {
  if (command.expiresAt < Date.now()) throw new Error("This action expired before it could run");

  if (command.owner) {
    owner = command.owner;

    return "Control changed";
  }

  if (command.source !== owner)
    throw new Error(
      owner === "user"
        ? "The user has control. Wait until they return control to the agent."
        : "Take control before interacting with the browser.",
    );

  if (command.cookies) {
    const path = "/tmp/crm-browser-cookies.json";

    try {
      await writeFile(path, JSON.stringify({ cookies: command.cookies, origins: [] }), {
        mode: 0o600,
      });
      await run(["state", "load", path]);

      return "Cookies imported";
    } finally {
      await unlink(path).catch(() => undefined);
    }
  }

  if (command.args[0] === "mouse" && command.args[1] === "click") {
    await run(["mouse", "move", ...command.args.slice(2)]);
    await run(["mouse", "down"]);

    return run(["mouse", "up"]);
  }

  return run(command.args);
}

const executable = await readFile("/workspace/browser/executable", "utf8").catch(() => "");

if (executable.trim()) process.env["AGENT_BROWSER_EXECUTABLE_PATH"] = executable.trim();

const relayEndpoint = process.env["CRM_BROWSER_RELAY_ENDPOINT"];
const relayLease = process.env["CRM_BROWSER_RELAY_LEASE"];

const relay =
  relayEndpoint && relayLease ? await startRelayProxy(relayEndpoint, token, relayLease) : undefined;

if (relay) process.env["AGENT_BROWSER_PROXY"] = relay.url;

// A daemon retains launch flags. Restart it when reconnecting or changing the network.
await run(["close"]).catch(() => undefined);

await run(["open", "about:blank"]);

// The bridge is a serial command consumer; concurrent awaits would reorder browser actions.
/* oxlint-disable no-await-in-loop */

while (true) {
  try {
    try {
      await run(["screenshot", "/tmp/crm-browser.jpg"]);
      image = (await readFile("/tmp/crm-browser.jpg")).toString("base64");
      const listing = tabResponse.parse(JSON.parse(await run(["tab", "list"])));
      tabs = listing.data.tabs.slice(0, 100).map((tab) => ({
        id: tab.tabId,
        title: tab.title.slice(0, 1024),
        url: tab.url.slice(0, 8192),
        active: tab.active,
      }));
    } catch {
      image = null;
    }

    const active = tabs.find((tab) => tab.active);

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        result,
        view: {
          connected: true,
          network: relay ? "device" : "cloud",
          networkConnected: relay?.connected() ?? true,
          owner,
          image,
          tabs,
          url: active?.url ?? "",
          title: active?.title ?? "Browser",
          updatedAt: Date.now(),
        },
      }),
    });

    if (response.status === 401 || response.status === 403) break;

    if (!response.ok) throw new Error("Browser connection interrupted");
    result = undefined;
    const command = commandSchema.nullable().parse(await response.json());

    if (command) {
      try {
        result = { id: command.id, ok: true, output: await execute(command) };
      } catch (error) {
        result = {
          id: command.id,
          ok: false,
          output: error instanceof Error ? error.message : "Browser action failed",
        };
      }
    } else await delay(750);
  } catch {
    await delay(2000);
  }
}

relay?.close();

// An expired bridge must not close a browser already reconnected by a newer bridge.

/* oxlint-enable no-await-in-loop */
