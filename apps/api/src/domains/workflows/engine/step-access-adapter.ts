import { mintAgentToken } from "@comp/core/auth/agent-token";
import { Effect, Option, Redacted } from "effect";
import { AppConfig } from "../../../config.ts";
import { storeCall } from "../../../platform/failures.ts";
import { CompTools } from "../../comp-tools/comp-tools.ts";
import type { StepAccessService } from "./ports.ts";

/**
 * How step code reaches the API (spec 5.2): the app origin (which proxies /api/*), step tokens
 * signed with the agent secret, and the gateway's read-only tools. Without the secret the engine
 * is off and signs nothing.
 */
export const makeStepAccess = Effect.gen(function* () {
  const config = yield* AppConfig;
  const compTools = yield* CompTools;

  // The gateway's read-only tools; a step's write grants are every other tool.
  const readOnly = new Set(
    compTools
      .forCaller({ userId: "", workspaceId: "" })
      .filter((entry) => entry.tool.annotations?.readOnlyHint === true)
      .map((entry) => entry.tool.name.replace(/^comp__/, "")),
  );

  const secret = Option.map(config.agentProxySecret, Redacted.value);

  const access: StepAccessService = {
    apiUrl: config.authUrl.origin,
    readOnlyTool: (tool) => readOnly.has(tool),
    mintToken: (claims, now, ttlMs) =>
      Option.match(secret, {
        onNone: () => Effect.die("Workflows are not set up on this server."),
        onSome: (value) =>
          storeCall("workflows.mint-token", () => mintAgentToken(value, claims, now, ttlMs)),
      }),
  };

  return access;
});
