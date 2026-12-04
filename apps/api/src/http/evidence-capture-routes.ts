import { decodeCaptureFacts } from "@comp/core/evidence-capture";
import { Effect, Layer, Option, Result, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { Auth, type McpPrincipal } from "../services/Auth.ts";
import { CaptureRefused, type CaptureStore } from "../services/browser-evidence/contracts.ts";
import { EvidenceCaptures } from "../services/evidence-captures.ts";

/**
 * The agent's capture upload (ADR 0058): the browser tool sends the PNG its browser made and the
 * facts it read from that browser, with the chat's agent token. The model never makes the file;
 * the API hashes it, stamps it and keeps it. Members read captures through `CompApi`.
 */

const UploadBody = Schema.Struct({
  evidence_id: Schema.optional(Schema.NullOr(Schema.String)),
  /** The chat the capture was made in. */
  origin_id: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
  /** The PNG, base64. */
  png: Schema.String,
  facts: Schema.Unknown,
});

const decodeBody = Schema.decodeUnknownOption(UploadBody);

const refuse = (message: string, status: number) => Response.json({ message }, { status });

export interface CaptureUploadDeps {
  readonly captures: CaptureStore;
  /** Whether the user is a member of the workspace. */
  readonly isMember: (workspaceId: string, userId: string) => Promise<boolean>;
  readonly log: (message: string, cause?: unknown) => void;
}

/** `POST /api/agent/evidence/captures` for a verified principal. */
export async function handleCaptureUpload(
  deps: CaptureUploadDeps,
  request: Request,
  principal: Pick<McpPrincipal, "userId" | "workspaceId">,
): Promise<Response> {
  const body = Option.getOrNull(decodeBody(await request.json().catch(() => null)));

  if (body === null) return refuse("Send png (base64) and facts.", 400);

  const facts = decodeCaptureFacts(body.facts);

  if (Result.isFailure(facts)) return refuse("The capture's facts are not valid.", 400);

  let png: Uint8Array;

  try {
    png = Uint8Array.fromBase64(body.png);
  } catch {
    return refuse("The capture is not valid base64.", 400);
  }

  if (!(await deps.isMember(principal.workspaceId, principal.userId)))
    return refuse("You are not a member of this workspace.", 403);

  try {
    const created = await deps.captures.create({
      workspaceId: principal.workspaceId,
      evidenceId: body.evidence_id ?? null,
      actor: { kind: "chat", userId: principal.userId, originId: body.origin_id ?? null },
      png,
      facts: facts.success,
    });

    return Response.json(
      {
        id: created.id,
        sha256: created.sha256,
        captured_at: created.capturedAt,
        received_at: created.receivedAt,
        timestamped: created.timestamped,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (cause) {
    if (cause instanceof CaptureRefused) return refuse(cause.message, 422);

    deps.log("evidence captures: an upload failed", cause);

    return refuse("The capture could not be stored. Try again.", 500);
  }
}

export const EvidenceCaptureRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const captures = yield* EvidenceCaptures;

    const deps: CaptureUploadDeps = {
      captures,
      isMember: captures.isMember,
      log: (message, cause) => void Effect.runFork(Effect.logWarning(message, cause)),
    };

    const upload = auth.protectMcp((request, principal) =>
      handleCaptureUpload(deps, request, principal),
    );

    yield* router.add("POST", "/api/agent/evidence/captures", () =>
      HttpEffect.fromWebHandler(upload),
    );
  }),
);
