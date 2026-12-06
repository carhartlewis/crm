import {
  builtinStepOf,
  decodeDefinition,
  type WorkflowDefinition,
} from "@comp/workflows/definition";
import { enrichmentStatusOf, mirrorsEnrichment } from "@comp/workflows/enrichment";
import { nextRunAt } from "@comp/workflows/schedule";
import { Effect, Option } from "effect";
import { decodeVersion, stepRows, subjectDedupeKey } from "../workflow-plan.ts";
import {
  type RunRow,
  type VersionRow,
  type WorkflowRow,
  WorkflowStore,
} from "../workflow-store.ts";
import { type EngineCall, engineKv, nowDate } from "./context.ts";
import { NOT_RUNNABLE_MESSAGE, PROVISION_REQUEST_SECONDS, provisionKey } from "./keys.ts";
import { EngineJobs, EngineSettings } from "./ports.ts";
import { checkManualInput, decodeSchedule, isString } from "./rules.ts";
import { runMember, WorkflowSlots } from "./slots.ts";
import type { RunRefusal, RunTarget, StartRunInput, StartRunResult } from "./types.ts";

/** Runs: the schedule tick, manual runs and previews, cancel and the status mirror (spec 4.5, 5). */

/** The research status mirror (spec 5.4): a research run's status on its record. */
export const mirror = Effect.fnUntraced(function* (
  run: RunRow,
  workflow: WorkflowRow | null,
  patch: Partial<RunRow> = {},
) {
  const store = yield* WorkflowStore;
  const current = { ...run, ...patch };

  if (current.triggerType === "preview" || !workflow || !mirrorsEnrichment(workflow)) return;

  const kind = current.subjectKind;

  if ((kind !== "company" && kind !== "contact") || !current.subjectId) return;

  const status = enrichmentStatusOf(current);

  yield* store
    .setEnrichment(kind, current.workspaceId, current.subjectId, status.status, status.error)
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning(`workflows: mirror for ${current.id} failed`, cause),
      ),
    );
});

/** Queues the workspace's provision job, at most once a minute; false when there is none. */
export const requestProvision = Effect.fnUntraced(function* (workspaceId: string) {
  const jobs = yield* EngineJobs;
  const kv = yield* engineKv;

  if (!jobs.provision) return false;

  if ((yield* kv.increment(provisionKey(workspaceId), PROVISION_REQUEST_SECONDS)) === 1)
    yield* jobs.provision(workspaceId);

  return true;
});

/** The schedule tick (spec 4.5, 5): runs of schedule triggers that are due. Dispatch is the hub's. */
export const scheduleTick = Effect.fnUntraced(function* () {
  const store = yield* WorkflowStore;
  const jobs = yield* EngineJobs;
  const { newId } = yield* EngineSettings;
  const at = yield* nowDate;

  const runs = yield* store.claimSchedules(at, 100, (trigger, workflow, version) => {
    const config = Option.getOrNull(decodeSchedule(trigger.config));
    const next = config ? nextRunAt(config, at, workflow.id) : null;
    const definition = decodeVersion(version);

    if (
      !config ||
      !definition ||
      !version ||
      workflow.status !== "active" ||
      workflow.suspendedReason !== null ||
      version.id !== workflow.activeVersionId
    )
      return { run: null, nextRunAt: next };

    return {
      nextRunAt: next,
      run: {
        id: newId("workflow_run"),
        workspaceId: workflow.workspaceId,
        workflowId: workflow.id,
        versionId: version.id,
        triggerType: "schedule",
        eventId: null,
        triggerId: trigger.id,
        scheduledSlot: trigger.nextRunAt ?? at,
        requestKey: null,
        dedupeKey: null,
        input: null,
        subjectKind: null,
        subjectId: null,
        startedBy: null,
        actsAs: version.publishedBy,
        steps: stepRows(definition, newId),
      },
    };
  });

  yield* Effect.forEach(runs, (run) => jobs.run(run.id), {
    concurrency: "unbounded",
    discard: true,
  });

  return runs.length;
});

/** The version a run of the workflow runs, decoded; a preview saves the draft as one first. */
export const runTarget = Effect.fnUntraced(function* (
  workflow: WorkflowRow,
  input: Pick<StartRunInput, "kind" | "versionId" | "startedBy">,
): EngineCall<RunTarget | RunRefusal> {
  const store = yield* WorkflowStore;
  const { newId } = yield* EngineSettings;
  let version: VersionRow | null;
  let definition: WorkflowDefinition | null;

  if (input.kind === "preview") {
    if (input.versionId) {
      version = yield* store.version(input.versionId);
      definition = version?.workflowId === workflow.id ? decodeVersion(version) : null;
    } else {
      const draft = decodeDefinition(workflow.draftDefinition);

      if (!draft.ok)
        return {
          ok: false,
          reason: "invalid",
          message: draft.problems[0]?.message ?? "The draft is not a valid workflow.",
        };

      if (!input.startedBy)
        return {
          ok: false,
          reason: "invalid",
          message: "A preview needs the member who starts it.",
        };

      version = yield* store.insertPreviewVersion(
        workflow,
        draft.definition,
        input.startedBy,
        newId("workflow_version"),
      );
      definition = draft.definition;
    }
  } else {
    if (workflow.status === "archived" || !workflow.activeVersionId)
      return {
        ok: false,
        reason: "not_published",
        message: "Publish the workflow before you run it.",
      };

    version = yield* store.version(workflow.activeVersionId);
    definition = decodeVersion(version);
  }

  if (!version || !definition)
    return { ok: false, reason: "invalid", message: "The workflow's version can't be read." };

  return { ok: true, workflow, version, definition };
});

/** Inserts the run (or finds the one its request or dedupe key already holds) and queues it. */
export const createRun = Effect.fnUntraced(function* (
  input: StartRunInput,
  { workflow, version, definition }: RunTarget,
) {
  const store = yield* WorkflowStore;
  const jobs = yield* EngineJobs;
  const { newId } = yield* EngineSettings;
  const manual = checkManualInput(definition.manual, input.input);

  if (!manual.ok) return { ok: false, reason: "invalid", message: manual.error } as const;

  const configured = definition.manual?.subject;
  const fromInput = configured ? manual.input[configured.from] : undefined;

  const subject =
    input.subject ??
    (configured && isString(fromInput) ? { kind: configured.kind, id: fromInput } : null);

  const dedupeKey =
    input.dedupeKey ?? (input.kind === "manual" ? subjectDedupeKey(definition, subject) : null);

  const result = yield* store.insertRun({
    id: newId("workflow_run"),
    workspaceId: workflow.workspaceId,
    workflowId: workflow.id,
    versionId: version.id,
    triggerType: input.kind,
    eventId: null,
    triggerId: null,
    scheduledSlot: null,
    requestKey: input.requestKey ?? null,
    dedupeKey,
    input: manual.input,
    subjectKind: subject?.kind ?? null,
    subjectId: subject?.id ?? null,
    startedBy: input.startedBy,
    actsAs: input.kind === "preview" ? input.startedBy : (version.publishedBy ?? input.startedBy),
    steps: stepRows(definition, newId),
  });

  if (result.kind === "created") {
    yield* mirror(result.run, workflow);
    yield* jobs.run(result.run.id);
  }

  return { ok: true, runId: result.run.id, existing: result.kind === "existing" } as const;
});

/** A manual run or a preview (spec 4.5, 6). */
export const startRun = Effect.fnUntraced(function* (input: StartRunInput) {
  const store = yield* WorkflowStore;
  const workflow = yield* store.workflow(input.workflowId);

  if (!workflow || workflow.workspaceId !== input.workspaceId)
    return { ok: false, reason: "not_found", message: "Workflow not found" } as const;

  const target = yield* runTarget(workflow, input);

  if (!target.ok) return target;

  // A check runs on its own events or scans (ADR 0057); a preview may still try its steps.
  if (input.kind === "manual" && builtinStepOf(target.definition))
    return { ok: false, reason: "not_runnable", message: NOT_RUNNABLE_MESSAGE } as const;

  const result: StartRunResult = yield* createRun(input, target);

  return result;
});

/**
 * Stops a run: no new steps or items start; running ones finish (spec 4.4). The txid is the
 * transaction that marked the run canceled, so the browser can wait for it on the run's shape;
 * null when nothing changed (no such run in the workspace, or it had already ended).
 */
export const cancelRun = Effect.fnUntraced(function* (runId: string, workspaceId?: string) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const run = yield* store.run(runId);

  if (!run || (workspaceId !== undefined && run.workspaceId !== workspaceId))
    return { canceled: false, txid: null };

  const ended = yield* store.cancelRun(runId, yield* nowDate);

  if (!ended) return { canceled: false, txid: null };

  yield* slots.release(run.workspaceId, run.workflowId, runMember(runId));
  yield* mirror(run, yield* store.workflow(run.workflowId), { status: "canceled" });

  return { canceled: true, txid: ended.txid };
});

/** Who the run's steps act as at its start (7.1); null with a reason when nobody can. */
export const actorFor = Effect.fnUntraced(function* (
  run: RunRow,
  version: VersionRow,
): EngineCall<
  { readonly userId: string } | { readonly error: string; readonly publisherLeft: boolean }
> {
  const store = yield* WorkflowStore;

  if (run.triggerType === "preview") {
    return run.startedBy && (yield* store.isMember(run.workspaceId, run.startedBy))
      ? { userId: run.startedBy }
      : {
          error: "The member who started this preview left the workspace.",
          publisherLeft: false,
        };
  }

  if (version.publishedBy) {
    return (yield* store.isMember(run.workspaceId, version.publishedBy))
      ? { userId: version.publishedBy }
      : {
          error: "The member who published this workflow left the workspace. Publish it again.",
          publisherLeft: true,
        };
  }

  if (run.actsAs && (yield* store.isMember(run.workspaceId, run.actsAs)))
    return { userId: run.actsAs };

  const owner = yield* store.workspaceOwner(run.workspaceId);

  return owner
    ? { userId: owner }
    : { error: "Nobody in the workspace can run this workflow.", publisherLeft: false };
});

export const failRun = Effect.fnUntraced(function* (
  run: RunRow,
  workflow: WorkflowRow | null,
  error: string,
) {
  const store = yield* WorkflowStore;
  const patch = { status: "failed" as const, error, finishedAt: yield* nowDate };

  if (yield* store.updateRun(run.id, patch, ["queued", "running", "waiting"]))
    yield* mirror(run, workflow, patch);
});
