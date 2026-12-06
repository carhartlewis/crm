import type { WorkflowNode } from "@comp/workflows/definition";
import { Context, Effect, Layer } from "effect";
import { CaptureStep } from "../../browser-evidence/step/capture-step.ts";

/** What a browser capture step needs to know about its run. */
export interface BrowserCaptureRequest {
  readonly workspaceId: string;
  readonly runId: string;
  readonly nodeKey: string;
  /** The member the run acts for. */
  readonly actsAs: string | null;
  /** When the run started, in epoch ms: a step stops waiting for a sign-in after a while. */
  readonly runStartedAt: number;
  readonly config: NonNullable<WorkflowNode["browser"]>;
}

/** How a browser capture step ended: done, waiting for a sign-in, or failed. */
export type BrowserCaptureResult =
  | {
      readonly kind: "captured";
      readonly output: {
        readonly capture_id: string;
        readonly proof_id: string;
        readonly url: string;
      };
      readonly log: string;
    }
  | {
      readonly kind: "needs_login";
      readonly signinId: string;
      /**
       * What it waits for: a new sign-in, its owner's desktop app, or the agent's judge, which
       * did not answer (ADR 0061).
       */
      readonly reason?: "needs_login" | "desktop" | "judge";
      /** When to look again if no sign-in wakes the step first. */
      readonly recheckAt: number;
      readonly log: string;
    }
  | { readonly kind: "failed"; readonly error: string };

/** Runs one browser capture step; every failure is a `failed` result. */
export type BrowserCaptureStep = (
  request: BrowserCaptureRequest,
) => Effect.Effect<BrowserCaptureResult>;

/**
 * Runs a browser capture step (ADR 0058) in the API: the browser runner with a saved sign-in.
 * The live step is browser-evidence's `CaptureStep`.
 */
export class BrowserCapture extends Context.Service<
  BrowserCapture,
  { readonly capture: BrowserCaptureStep }
>()("@comp/api/workflows/BrowserCapture") {
  static readonly layer = Layer.effect(
    BrowserCapture,
    Effect.gen(function* () {
      const step = yield* CaptureStep;

      return { capture: step.run };
    }),
  );
}
