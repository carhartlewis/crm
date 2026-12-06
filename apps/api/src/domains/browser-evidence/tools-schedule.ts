import { createId, ID_PREFIXES } from "@comp/core/ids";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";
import { Effect } from "effect";
import type { Pool } from "pg";
import type { StoreError } from "../../platform/failures.ts";
import type { WorkflowDrafts } from "../workflows/workflow-drafts.ts";
import { CAPTURE_STEP_KEY, planSchedule, type ScheduleInput } from "./schedule.ts";
import type { BrowserEvidenceToolDeps } from "./tools.ts";
import { pgExistingSchedule, pgScheduleFacts } from "./tools-pg.ts";

/** The draft operations a scheduled capture uses: create, write its step, publish. */
export type ScheduleWorkflows = Pick<WorkflowDrafts["Service"], "create" | "editDraft" | "publish">;

/** Why scheduling failed, as the model reads it. */
const messageOf = (error: { readonly message: string }, fallback: string) =>
  error.message || fallback;

/**
 * `schedule_evidence_capture` over Postgres and the workflow drafts: plan, find a live one, or
 * create the draft, write its step and schedule, and publish it as the member.
 */
export function makeSchedule(
  pool: Pool,
  workflows: ScheduleWorkflows,
  /** The caller's own sign-in for a site, run in their desktop app where they signed in. */
  createSignin: (
    caller: { readonly userId: string; readonly workspaceId: string },
    site: string,
    signinUrl: string,
  ) => Effect.Effect<string, StoreError>,
): BrowserEvidenceToolDeps["schedule"] {
  const created = Effect.fnUntraced(
    function* (
      caller: { readonly userId: string; readonly workspaceId: string },
      plan: { readonly name: string; readonly description: string; readonly cron: string },
      cadence: string,
      node: JsonValue,
    ) {
      const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };
      const id = createId(ID_PREFIXES.workflow);

      if (!isJsonObject(node))
        return { ok: false as const, message: "The capture step did not encode." };

      yield* workflows.create(actor, { id, name: plan.name, description: plan.description });
      yield* workflows.editDraft(actor, id, [
        { op: "add_step", node },
        { op: "set_edges", edges: [{ from: "trigger", to: CAPTURE_STEP_KEY }] },
        {
          op: "set_triggers",
          triggers: [
            { type: "schedule", schedule: { cron: plan.cron, timezone: "UTC" }, enabled: true },
          ],
        },
      ]);
      yield* workflows.publish(actor, id, `Captures the page ${cadence}.`);

      return { ok: true as const, workflow_id: id, name: plan.name, cadence, existing: false };
    },
    (effect) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.succeed({
            ok: false as const,
            message: messageOf(error, "The scheduled capture could not be created."),
          }),
        ),
        Effect.catchDefect(() =>
          Effect.succeed({
            ok: false as const,
            message: "The scheduled capture could not be created.",
          }),
        ),
      ),
  );

  return Effect.fn("BrowserEvidence.schedule")(function* (
    caller: { readonly userId: string; readonly workspaceId: string },
    input: ScheduleInput,
  ) {
    const planned = pgScheduleFacts(pool, caller.workspaceId, caller.userId, input).pipe(
      Effect.map((facts) => planSchedule(facts, input, caller.userId)),
    );

    let plan = yield* planned;

    if (plan.kind === "new_signin") {
      yield* createSignin(caller, plan.site, plan.signinUrl);
      plan = yield* planned;
    }

    if (plan.kind === "refused") return { ok: false as const, message: plan.message };

    if (plan.kind === "new_signin")
      return { ok: false as const, message: "The browser sign-in could not be made." };

    const existing = yield* pgExistingSchedule(
      pool,
      caller.workspaceId,
      input.evidence_id,
      plan.signinId,
    );

    if (existing)
      return {
        ok: true as const,
        workflow_id: existing.id,
        name: existing.name,
        cadence: plan.cadence,
        existing: true,
      };

    // The step as plain JSON, the form a draft operation takes.
    const node: JsonValue = JSON.parse(JSON.stringify(plan.node));

    return yield* created(caller, plan, plan.cadence, node);
  });
}
