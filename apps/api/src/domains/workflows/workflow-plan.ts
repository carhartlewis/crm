import {
  builtinStepOf,
  decodeDefinition,
  type WorkflowDefinition,
} from "@comp/workflows/definition";
import { EVENT_SUBJECTS, isEventType, matchTriggers } from "@comp/workflows/events";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Option, Schema } from "effect";
import type { CheckTarget } from "../hub/hub-store.ts";
import type { EventRow, ListeningTrigger, NewRun, VersionRow } from "./workflow-store.ts";

/**
 * Which workflow runs an event starts (ADR 0054, spec 8.1). Pure: the hub's dispatch calls it
 * inside its claim transaction, whether or not the engine is on, and inserts the runs it plans.
 * The engine uses the same helpers for schedule, manual and preview runs.
 */

/** Makes the ids of a run and its step rows (`createId(ID_PREFIXES.<kind>)` in the API). */
export type PlanId = (kind: "workflow_run" | "workflow_step_run") => string;

/** One step row per node of the definition, each `pending`. */
export function stepRows(definition: WorkflowDefinition, newId: PlanId) {
  return definition.nodes.map((node) => ({
    id: newId("workflow_step_run"),
    nodeKey: node.key,
    nodeName: node.name,
  }));
}

/** A frozen version's definition, or null when it no longer decodes. */
export function decodeVersion(version: VersionRow | null) {
  if (!version) return null;

  const decoded = decodeDefinition(version.definition);

  return decoded.ok ? decoded.definition : null;
}

/** The table an event type's subject lives in, for run history. */
export function subjectOf(type: string, subjectId: string | null) {
  return isEventType(type) && subjectId ? { kind: EVENT_SUBJECTS[type], id: subjectId } : null;
}

/** One live run per record when the definition asks for it (`manual.dedupe`), whatever started it. */
export function subjectDedupeKey(
  definition: WorkflowDefinition,
  subject: { readonly kind: string; readonly id: string } | null,
) {
  return definition.manual?.dedupe && subject ? `${subject.kind}:${subject.id}` : null;
}

/** The payload an event run keeps (`inputs.event`): the event row is pruned after 7 days. */
export function eventPayload(event: EventRow): JsonObject {
  return {
    type: event.type,
    subjectId: event.subjectId ?? "",
    actorUserId: event.actorUserId,
    occurredAt: event.occurredAt.toISOString(),
  };
}

const decodeTriggerEvent = Schema.decodeUnknownOption(Schema.Struct({ event: Schema.String }));

/** An event trigger's stored config, as `matchTriggers` reads it. */
function triggerEventOf(config: JsonValue): { readonly event?: string } {
  return Option.getOrElse(decodeTriggerEvent(config), () => ({}));
}

/**
 * The runs an event starts: matching triggers on active, published, unsuspended workflows. A
 * check's workflow (a definition with a built-in step) is never started here: the hub makes one
 * run per delivery (`planCheckRun`, ADR 0057).
 */
export function planEvent(
  event: EventRow,
  listening: readonly ListeningTrigger[],
  newId: PlanId,
): NewRun[] {
  const { type } = event;

  if (!isEventType(type)) return [];

  const matched = new Set(
    matchTriggers(
      { type },
      listening.map(({ trigger }) => ({
        id: trigger.id,
        type: trigger.type,
        enabled: trigger.enabled,
        config: triggerEventOf(trigger.config),
      })),
    ),
  );

  return listening.flatMap(({ trigger, workflow, version }) => {
    if (!matched.has(trigger.id)) return [];

    if (
      workflow.status !== "active" ||
      workflow.suspendedReason !== null ||
      !version ||
      version.id !== workflow.activeVersionId
    )
      return [];

    const definition = decodeVersion(version);

    if (!definition || builtinStepOf(definition)) return [];

    const subject = subjectOf(event.type, event.subjectId);

    return [
      {
        id: newId("workflow_run"),
        workspaceId: event.workspaceId,
        workflowId: workflow.id,
        versionId: version.id,
        triggerType: "event",
        eventId: event.id,
        triggerId: trigger.id,
        scheduledSlot: null,
        requestKey: null,
        // The same key a manual run takes, so an event run and a manual run about the same
        // record never run side by side.
        dedupeKey: subjectDedupeKey(definition, subject),
        input: eventPayload(event),
        subjectKind: subject?.kind ?? null,
        subjectId: subject?.id ?? null,
        startedBy: null,
        // The publisher; a preset version acts as the event's actor (checked at start).
        actsAs: version.publishedBy ?? event.actorUserId,
        steps: stepRows(definition, newId),
      },
    ];
  });
}

/**
 * The run of one delivery (ADR 0057, spec 10.2): a run of the workspace's check workflow, with
 * the check's trigger row for the event type, driven by the hub until its built-in step ends.
 * Null when the check is archived, has no readable active version, or its version does not
 * listen to the event (an older preset version): the delivery still runs, without a run. A
 * paused or suspended check still gets its run: pause holds the delivery, and suspension only
 * skips the added steps.
 */
export function planCheckRun(event: EventRow, check: CheckTarget, newId: PlanId): NewRun | null {
  const { workflow, version } = check;

  if (workflow.status === "archived" || !version || version.id !== workflow.activeVersionId)
    return null;

  const definition = decodeVersion(version);

  if (!definition || !builtinStepOf(definition)) return null;

  const trigger = check.triggers.find(
    (row) =>
      row.type === "event" &&
      row.enabled &&
      row.workflowId === workflow.id &&
      triggerEventOf(row.config).event === event.type,
  );

  if (!trigger) return null;

  const subject = subjectOf(event.type, event.subjectId);

  return {
    id: newId("workflow_run"),
    workspaceId: event.workspaceId,
    workflowId: workflow.id,
    versionId: version.id,
    triggerType: "event",
    eventId: event.id,
    triggerId: trigger.id,
    scheduledSlot: null,
    requestKey: null,
    dedupeKey: null,
    input: eventPayload(event),
    subjectKind: subject?.kind ?? null,
    subjectId: subject?.id ?? null,
    startedBy: null,
    actsAs: version.publishedBy ?? event.actorUserId,
    driver: "hub",
    steps: stepRows(definition, newId),
  };
}
