/**
 * Agent tokens (ADR 0018): how the eve agent calls the CRM API for a chat's caller. The API
 * already checked the caller when it forwarded the chat request, and it named the user and the
 * chat's workspace. The agent signs those two with the secret both share (`AGENT_PROXY_SECRET`)
 * for a few minutes, so connections, skills and memory need no separate sign-in. The API checks
 * the signature, the expiry and the membership again on every call.
 *
 * Format: `comp1.<base64url JSON { u, w, exp, o?, r?, s? }>.<base64url HMAC-SHA256>`. `o` is what
 * runs the turn and `r` the record it is about (`kind:id`), so paid calls are filed under them
 * (ADR 0027); they grant nothing. They can only narrow a token: the workflow editor's routes
 * (`/api/agent/workflows/:id/*`) need origin `workflow-editor` and `r` set to `workflow:<id>`.
 *
 * A step token (`s`, spec 5.2) is what the workflow engine mints for one code step: its run, step,
 * `each` item, the tools the step may call and the preview flag. Only the step gateway
 * (`/api/agent/workflows/step-tool`) accepts it; every other agent route refuses it. It lives for
 * the step's time limit plus one minute.
 */

import { Option, Schema } from "effect";

export const AGENT_TOKEN_PREFIX = "comp1.";

/** How long a minted token is valid. */
export const AGENT_TOKEN_TTL_MS = 5 * 60 * 1000;

/**
 * `workflow` is an agent step's session or a code step's token; `workflow-editor` is the
 * `workflows` agent's chat beside a workflow.
 */
export const AGENT_TOKEN_ORIGINS = [
  "chat",
  "research",
  "sheet",
  "workflow",
  "workflow-editor",
] as const;

export type AgentTokenOrigin = (typeof AGENT_TOKEN_ORIGINS)[number];

/** A tool a step may call: a `comp__` tool without its prefix, or a connected app. */
export type StepGrant =
  | { readonly kind: "comp"; readonly tool: string }
  | { readonly kind: "app"; readonly connectionId: string; readonly access: "read" | "write" };

/** The one step a step token is for (spec 5.2). */
export interface StepScope {
  readonly runId: string;
  readonly nodeKey: string;
  /** The `each` item, or null for a plain step. */
  readonly itemIndex: number | null;
  /**
   * Which execution of the step (its `attempt`): a step that waits and runs again, or runs again
   * after an infrastructure failure, counts its calls from 1 again, so the gateway's replay key
   * must tell the executions apart.
   */
  readonly attempt?: number | undefined;
  readonly grants: readonly StepGrant[];
  /** In a preview, the gateway answers writes with a stub and records them as "would do". */
  readonly preview: boolean;
}

export interface AgentTokenClaims {
  readonly userId: string;
  readonly workspaceId: string;
  readonly origin?: AgentTokenOrigin;
  readonly record?: { readonly kind: string; readonly id: string } | null;
  /** Set only on a step token. */
  readonly step?: StepScope;
}

const encoder = new TextEncoder();

// Buffer, not `Uint8Array#toBase64`: the agent runs on Node, which lacks the newer method.
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

const fromBase64url = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

async function sign(secret: string, data: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

  return {
    key,
    signature: new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data))),
  };
}

/** `ttlMs` overrides how long the token is valid; a step token lives for its step's limit. */
export async function mintAgentToken(
  secret: string,
  claims: AgentTokenClaims,
  now: number = Date.now(),
  ttlMs: number = AGENT_TOKEN_TTL_MS,
) {
  const { step } = claims;

  const payload = base64url(
    encoder.encode(
      JSON.stringify({
        u: claims.userId,
        w: claims.workspaceId,
        exp: now + ttlMs,
        // Undefined fields drop out of the JSON.
        o: claims.origin,
        r: claims.record ? `${claims.record.kind}:${claims.record.id}` : undefined,
        s: step
          ? {
              run: step.runId,
              node: step.nodeKey,
              item: step.itemIndex ?? undefined,
              a: step.attempt,
              g: step.grants,
              p: step.preview,
            }
          : undefined,
      }),
    ),
  );

  const { signature } = await sign(secret, `${AGENT_TOKEN_PREFIX}${payload}`);

  return `${AGENT_TOKEN_PREFIX}${payload}.${base64url(signature)}`;
}

export function isAgentToken(token: string) {
  return token.startsWith(AGENT_TOKEN_PREFIX);
}

const Grant = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("comp"), tool: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("app"),
    connectionId: Schema.String,
    access: Schema.Literals(["read", "write"]),
  }),
]);

const Step = Schema.Struct({
  run: Schema.String,
  node: Schema.String,
  item: Schema.optional(Schema.Int),
  a: Schema.optional(Schema.Int),
  g: Schema.Array(Grant),
  p: Schema.Boolean,
});

const Payload = Schema.fromJsonString(
  Schema.Struct({
    u: Schema.String,
    w: Schema.String,
    exp: Schema.Number,
    o: Schema.optional(Schema.Literals(AGENT_TOKEN_ORIGINS)),
    r: Schema.optional(Schema.String),
    s: Schema.optional(Step),
  }),
);

const decodePayload = Schema.decodeUnknownOption(Payload);

/** The claims of a valid, unexpired token signed with `secret`; null for anything else. */
export async function verifyAgentToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): Promise<AgentTokenClaims | null> {
  if (!isAgentToken(token)) return null;

  const [payload, signature] = token.slice(AGENT_TOKEN_PREFIX.length).split(".");

  if (!payload || !signature) return null;

  try {
    const { key } = await sign(secret, "");

    // `verify` compares in constant time.
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64url(signature),
      encoder.encode(`${AGENT_TOKEN_PREFIX}${payload}`),
    );

    if (!valid) return null;

    const claims = Option.getOrNull(
      decodePayload(new TextDecoder().decode(fromBase64url(payload))),
    );

    if (!claims?.u || !claims.w || claims.exp < now) return null;

    const [kind, id] = claims.r?.split(":") ?? [];

    return {
      userId: claims.u,
      workspaceId: claims.w,
      origin: claims.o,
      record: kind && id ? { kind, id } : undefined,
      step: claims.s
        ? {
            runId: claims.s.run,
            nodeKey: claims.s.node,
            itemIndex: claims.s.item ?? null,
            attempt: claims.s.a,
            grants: claims.s.g,
            preview: claims.s.p,
          }
        : undefined,
    };
  } catch {
    return null;
  }
}
