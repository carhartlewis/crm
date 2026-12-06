import { AgentUnavailable, FillTooLarge, Invalid } from "@comp/core/api";
import { Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import type { FillTarget } from "../../fields/fields.ts";
import { activeVersionOf, type WorkflowActor } from "../drafts/access.ts";
import type { WorkflowEngine } from "../engine/workflow-engine.ts";
import { presetByKey } from "../system-presets.ts";
import type { WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { draftOf } from "../workflow-draft.ts";

/** The system workflow that fills a field on every record (spec 9.1). */
const FILL_PRESET = "fill-field";

/** What a member's "Fill the rest" press asks for. */
export interface FillPress {
  /** Fill the records an agent already filled too. */
  readonly refill: boolean;
  /** The press: a double press (the same id) starts one run. */
  readonly pressId: string;
}

/**
 * "Fill the rest" (spec 9.1): a manual run of the `fill-field` system workflow, one live run per
 * field, at most its `each` limit of records. `Fields.fillTarget` finds the field and its count.
 */
export function fillMethods(store: WorkflowAdminStoreService, engine: WorkflowEngine["Service"]) {
  /**
   * The most records one `fill-field` run fills: its active version's `each` step's `maxItems`,
   * else the preset's.
   */
  const fillLimit = Effect.fn("Workflows.fillLimit")(function* (workspaceId: string) {
    const preset = presetByKey(FILL_PRESET);
    const workflow = yield* store.presetWorkflow(workspaceId, FILL_PRESET);
    const active = workflow ? yield* activeVersionOf(store, workflow) : null;
    const definition = active ? draftOf(active.definition) : preset?.definition;
    const step = definition?.nodes.find((node) => node.each !== null);

    return step?.each?.maxItems ?? 2000;
  }, dieOnStoreError);

  /** How many records a fill of the target would fill, and the most one fill allows. */
  const fillEstimate = Effect.fn("Workflows.fillEstimate")(function* (
    actor: WorkflowActor,
    target: FillTarget,
  ) {
    const max = yield* fillLimit(actor.activeWorkspaceId ?? "");

    return { count: target.count, max, entity: target.entity, label: target.label };
  });

  /** Starts the target's fill, or answers the live run a press with the same id started. */
  const startFill = Effect.fn("Workflows.startFill")(function* (
    actor: WorkflowActor,
    target: FillTarget,
    press: FillPress,
  ) {
    const max = yield* fillLimit(actor.activeWorkspaceId ?? "");

    if (target.count > max)
      return yield* new FillTooLarge({
        message: `${target.label} has ${target.count} empty records, more than one fill allows (${max}). An owner or admin can raise the limit in the Fill a field workflow.`,
        count: target.count,
        max,
      });

    return yield* engine
      .startPresetRun({
        workspaceId: actor.activeWorkspaceId ?? "",
        presetKey: FILL_PRESET,
        kind: "manual",
        input: { field_id: target.id, refill: press.refill },
        requestKey: `fill:${target.id}:${press.pressId}`,
        dedupeKey: `field:${target.id}`,
        startedBy: actor.userId,
      })
      .pipe(
        Effect.catchTag(
          "WorkflowRunRefused",
          (refused): Effect.Effect<never, AgentUnavailable | Invalid> =>
            refused.reason === "unavailable"
              ? Effect.fail(new AgentUnavailable({ message: refused.message }))
              : Effect.fail(new Invalid({ message: refused.message })),
        ),
      );
  });

  return { fillLimit, fillEstimate, startFill };
}
