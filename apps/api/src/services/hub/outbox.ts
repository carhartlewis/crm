import { EVENTS } from "@comp/core/events";
import { Schema } from "effect";
import type { HubRecordInput, OutboxRow } from "./hub-store.ts";

/**
 * An event as an outbox row (ADR 0054): its payload encoded by its catalog schema, which throws
 * for a payload that does not fit, so a bad event never reaches the outbox. API writes and the
 * clock record at depth 0; a listener's event is its cause's depth plus 1 (spec 8.2).
 */
export function outboxRow(
  input: HubRecordInput,
  id: string,
  depth = 0,
  causeEventId: string | null = null,
): OutboxRow {
  return {
    id,
    workspaceId: input.workspaceId,
    type: input.type,
    subjectId: input.subjectId,
    actorUserId: input.actorUserId ?? null,
    payload: Schema.encodeUnknownSync(EVENTS[input.type].schema)(input.payload),
    dedupeKey: input.dedupeKey ?? null,
    depth,
    causeEventId,
  };
}
