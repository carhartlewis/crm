/** The `workflow_event` outbox in memory, shared by the memory workflow and hub stores. */
import type { OutboxRow } from "../hub-store.ts";

export interface MemoryEventRow extends OutboxRow {
  readonly occurredAt: Date;
  readonly processedAt: Date | null;
}

const time = (date: Date) => date.getTime();

/** The outbox; `now` stamps each row it inserts or marks processed. */
export function createMemoryOutbox(now: () => number) {
  const events = new Map<string, MemoryEventRow>();
  let sequence = 0;
  /** Insertion order of each event: rows recorded in one moment keep their order. */
  const order = new Map<string, number>();

  const insert = (rows: readonly OutboxRow[]) => {
    let inserted = 0;

    for (const row of rows) {
      if (
        row.dedupeKey !== null &&
        [...events.values()].some(
          (event) => event.workspaceId === row.workspaceId && event.dedupeKey === row.dedupeKey,
        )
      )
        continue;

      events.set(row.id, { ...row, occurredAt: new Date(now()), processedAt: null });
      order.set(row.id, (sequence += 1));
      inserted += 1;
    }

    return inserted;
  };

  const sorted = () =>
    [...events.values()].toSorted(
      (a, b) =>
        time(a.occurredAt) - time(b.occurredAt) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    );

  return {
    insert,
    rows: sorted,
    get: (id: string) => events.get(id) ?? null,
    markProcessed: (id: string) => {
      const event = events.get(id);

      if (event) events.set(id, { ...event, processedAt: new Date(now()) });
    },
    delete: (id: string) => events.delete(id),
  };
}

export type MemoryOutbox = ReturnType<typeof createMemoryOutbox>;
