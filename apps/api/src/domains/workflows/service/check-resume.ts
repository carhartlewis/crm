import type { CheckId } from "@comp/workflows/checks";
import { Context, Effect, Layer } from "effect";
import { Hub } from "../../hub/hub.ts";

/**
 * After a check's resume commits (ADR 0057): its held deliveries run in order and its listener
 * reconciles the workspace. The hub does the work; `Workflows` only tells it. Never fails.
 */
export class CheckResume extends Context.Service<
  CheckResume,
  { readonly resumed: (workspaceId: string, check: CheckId) => Effect.Effect<void> }
>()("@comp/api/workflows/CheckResume") {
  /** Through the hub. */
  static readonly layer = Layer.effect(
    CheckResume,
    Effect.gen(function* () {
      const hub = yield* Hub;

      return CheckResume.of({
        resumed: (workspaceId, check) => Effect.asVoid(hub.resumed(workspaceId, check)),
      });
    }),
  );
}
