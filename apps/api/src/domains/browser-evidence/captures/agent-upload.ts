import type { CaptureFacts } from "@comp/core/evidence-capture";
import { Effect } from "effect";
import type { CaptureInput, CaptureStore } from "../contracts.ts";
import { NotWorkspaceMember } from "../errors.ts";

/** Who uploads: the user and workspace the agent's token names. */
export interface UploadCaller {
  readonly userId: string;
  readonly workspaceId: string;
}

/** What the agent's browser tool sends: the PNG its browser made and the facts it read. */
export interface AgentUploadInput {
  readonly evidenceId: string | null;
  /** The chat the capture was made in. */
  readonly originId: string | null;
  readonly png: Uint8Array;
  readonly facts: CaptureFacts;
}

/** The parts of `EvidenceCaptures` an upload uses. */
export interface UploadParts extends CaptureStore {
  readonly isMember: (workspaceId: string, userId: string) => Effect.Effect<boolean>;
}

/**
 * The agent's capture upload (ADR 0058): the token's user must still be a member of its
 * workspace each time, and the capture is a chat capture by that user. `EvidenceCaptures.upload`.
 */
export const agentUpload = (captures: UploadParts) =>
  Effect.fn("EvidenceCaptures.upload")(function* (caller: UploadCaller, input: AgentUploadInput) {
    if (!(yield* captures.isMember(caller.workspaceId, caller.userId)))
      return yield* new NotWorkspaceMember({ message: "You are not a member of this workspace." });

    const capture: CaptureInput = {
      workspaceId: caller.workspaceId,
      evidenceId: input.evidenceId,
      actor: { kind: "chat", userId: caller.userId, originId: input.originId },
      png: input.png,
      facts: input.facts,
    };

    return yield* captures.create(capture);
  });
