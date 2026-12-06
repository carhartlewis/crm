import type { WorkflowDetail } from "@comp/core/api";
import type { JsonValue } from "@comp/workflows/json";
import { Effect } from "effect";
import { activeVersionOf, type WorkflowAccess } from "../drafts/access.ts";
import { presetByKey } from "../system-presets.ts";
import type {
  AdminItem,
  AdminRun,
  AdminStep,
  AdminVersion,
  AdminWorkflow,
  WorkflowAdminStoreService,
} from "../workflow-admin-store.ts";
import {
  draftOf,
  draftProblems,
  draftVersionOf,
  graphOf,
  sameDefinition,
} from "../workflow-draft.ts";

/** How the `Workflows` service shows workflows, versions and runs to members and the agent. */

/** The most an agent read of a step's output carries. */
export const AGENT_OUTPUT_LIMIT = 8 * 1024;

/** A run as the `workflows` agent reads it (`get_run`). */
export interface AgentRunView {
  readonly id: string;
  readonly status: string;
  readonly triggerType: string;
  readonly error: string | null;
  readonly skippedReason: string | null;
  readonly steps: readonly {
    readonly key: string;
    readonly name: string;
    readonly status: string;
    readonly error: string | null;
    readonly log: string | null;
    readonly output: JsonValue | null;
    readonly wouldDo: JsonValue | null;
    /** An `each` step's batches; left out for other steps (the contract's `items?`). */
    readonly items?: {
      readonly succeeded: number;
      readonly failed: number;
      readonly total: number;
    };
  }[];
}

export const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** A step's output for the agent: whole when small, else its first 8 KB as text. */
export function agentOutput(output: JsonValue | null): JsonValue | null {
  if (output === null) return null;

  const text = JSON.stringify(output);

  return text.length <= AGENT_OUTPUT_LIMIT
    ? output
    : `${text.slice(0, AGENT_OUTPUT_LIMIT)}… (cut at ${AGENT_OUTPUT_LIMIT / 1024} KB)`;
}

/** A newer preset version for a changed system workflow, or null. */
function presetUpdateOf(workflow: AdminWorkflow): number | null {
  const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

  if (!preset || workflow.ownerKind !== "system" || workflow.customizedAt === null) return null;

  return (workflow.presetVersion ?? 0) < preset.version ? preset.version : null;
}

/** A version row as the versions list shows it. */
export function versionSummary(
  version: AdminVersion,
  workflow: AdminWorkflow,
  names: ReadonlyMap<string, { readonly name: string }>,
) {
  return {
    id: version.id,
    revision: version.revision,
    source: version.source,
    publishedBy: version.publishedBy,
    publishedByName: version.publishedBy ? (names.get(version.publishedBy)?.name ?? null) : null,
    note: version.note,
    createdAt: version.createdAt.toISOString(),
    active: version.id === workflow.activeVersionId,
  };
}

/** A run with its steps as the agent reads it; `items` counts an `each` step's batches. */
export function agentRunView(
  run: AdminRun,
  steps: readonly AdminStep[],
  items: readonly AdminItem[],
): AgentRunView {
  return {
    id: run.id,
    status: run.status,
    triggerType: run.triggerType,
    error: run.error,
    skippedReason: run.skippedReason,
    steps: steps.map((step) => {
      const mine = items.filter((item) => item.nodeKey === step.nodeKey);

      const view = {
        key: step.nodeKey,
        name: step.nodeName,
        status: step.status,
        error: step.error,
        log: step.log,
        output: agentOutput(step.output),
        wouldDo: step.wouldDo,
      };

      // The agent decodes `items` as an optional key: a null there would fail every run read.
      return mine.length === 0
        ? view
        : {
            ...view,
            items: {
              succeeded: mine.filter((item) => item.status === "succeeded").length,
              failed: mine.filter((item) => item.status === "failed").length,
              total: mine.length,
            },
          };
    }),
  };
}

/** A run with its steps and their batches, as the run page shows it. */
export function runDetailView(
  run: AdminRun,
  steps: readonly AdminStep[],
  items: readonly AdminItem[],
) {
  return {
    id: run.id,
    workflowId: run.workflowId,
    versionId: run.versionId,
    status: run.status,
    triggerType: run.triggerType,
    input: run.input,
    error: run.error,
    skippedReason: run.skippedReason,
    startedBy: run.startedBy,
    subjectKind: run.subjectKind,
    subjectId: run.subjectId,
    createdAt: run.createdAt.toISOString(),
    startedAt: iso(run.startedAt),
    finishedAt: iso(run.finishedAt),
    steps: steps.map((step) => ({
      key: step.nodeKey,
      name: step.nodeName,
      status: step.status,
      output: step.output,
      error: step.error,
      wouldDo: step.wouldDo,
      log: step.log,
      resumeState: step.resumeState,
      resumeAt: iso(step.resumeAt),
      attempt: step.attempt,
      sessionId: step.eveSessionId,
      startedAt: iso(step.startedAt),
      finishedAt: iso(step.finishedAt),
      items: items.flatMap((item) =>
        item.nodeKey === step.nodeKey
          ? [
              {
                index: item.index,
                status: item.status,
                items: item.items,
                output: item.output,
                error: item.error,
                startedAt: iso(item.startedAt),
                finishedAt: iso(item.finishedAt),
              },
            ]
          : [],
      ),
    })),
  };
}

/** The workflow as its page shows it: the draft as a graph, its problems and its versions. */
export const detailOf = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  found: WorkflowAccess,
) {
  const { workflow } = found;
  const draft = draftOf(workflow.draftDefinition);
  const active = yield* activeVersionOf(store, workflow);
  const activeDefinition = active ? draftOf(active.definition) : null;

  return {
    id: workflow.id,
    name: workflow.name,
    description: workflow.description,
    status: workflow.status,
    suspendedReason: workflow.suspendedReason,
    system: workflow.ownerKind === "system",
    presetKey: workflow.presetKey,
    presetVersion: workflow.presetVersion,
    presetUpdate: presetUpdateOf(workflow),
    customized: workflow.customizedAt !== null,
    canEdit: found.canEdit,
    activeRevision: active?.revision ?? null,
    draftDiffers: activeDefinition === null || !sameDefinition(draft, activeDefinition),
    draftVersion: draftVersionOf(workflow.draftDefinition),
    draftRevision: workflow.draftRevision,
    definition: graphOf(draft),
    problems: draftProblems(draft).map(({ path, message }) => ({ path, message })),
  } satisfies WorkflowDetail;
});
