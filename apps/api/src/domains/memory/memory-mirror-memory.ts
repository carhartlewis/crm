import type { MemoryFactRow, MemorySourceRow } from "@comp/core/memory";
import { Effect } from "effect";
import { type CopyOwner, keepsPending, type MemoryMirrorService } from "./memory-mirror.ts";

export type MirrorSourceRow = MemorySourceRow & CopyOwner;

export type MirrorFactRow = MemoryFactRow & CopyOwner;

/** The memory a row belongs to, as one string. */
const ownerKey = (owner: CopyOwner) =>
  [owner.workspaceId, owner.companyId, owner.contactId, owner.dealId].join("|");

/**
 * In-memory `MemoryMirror` for tests, with the database's cascade from a source to its facts.
 * `memories` are the workspaces and records `uncopied` looks at; `sources()` and `rows()` show the
 * copy.
 */
export function createMemoryMirror(
  options: { readonly memories?: readonly (CopyOwner & { readonly archived?: boolean })[] } = {},
) {
  const sources = new Map<string, MirrorSourceRow>();
  const facts = new Map<string, MirrorFactRow>();
  let writes = 0;
  let txid = 1000;

  const dropSource = (id: string) => {
    sources.delete(id);

    for (const [factId, fact] of facts) if (fact.sourceId === id) facts.delete(factId);
  };

  const mirror: MemoryMirrorService = {
    replace: (owner, rows, now) =>
      Effect.sync(() => {
        const key = ownerKey(owner);
        const listed = new Set(rows.sources.map((source) => source.id));

        const pending = [...sources.values()].filter(
          (row) =>
            ownerKey(row) === key &&
            !listed.has(row.id) &&
            keepsPending(
              { kind: row.kind, status: row.status, createdAt: new Date(row.createdAt) },
              now,
            ),
        );

        writes += 1;

        for (const [id, row] of sources) if (ownerKey(row) === key) dropSource(id);

        for (const [id, row] of facts) if (ownerKey(row) === key) facts.delete(id);

        for (const row of pending) sources.set(row.id, row);

        for (const source of rows.sources) sources.set(source.id, { ...source, ...owner });

        for (const fact of rows.facts) facts.set(fact.id, { ...fact, ...owner });

        return pending.length;
      }),
    addPending: (owner, source) =>
      Effect.sync(() => {
        if (sources.has(source.id)) return null;

        sources.set(source.id, { ...source, ...owner });
        txid += 1;

        return txid;
      }),
    forget: (owner, factIds) =>
      Effect.sync(() => {
        for (const id of factIds) {
          const fact = facts.get(id);

          if (fact && ownerKey(fact) === ownerKey(owner))
            facts.set(id, { ...fact, isForgotten: true });
        }
      }),
    removeSource: (workspaceId, sourceId) =>
      Effect.sync(() => {
        if (sources.get(sourceId)?.workspaceId === workspaceId) dropSource(sourceId);
      }),
    unsettled: (workspaceId) =>
      Effect.sync(() => {
        const owners = new Map<string, CopyOwner>();

        for (const { workspaceId: ws, companyId, contactId, dealId, status } of sources.values()) {
          const owner = { workspaceId: ws, companyId, contactId, dealId };

          if (ws === workspaceId && status === "processing") owners.set(ownerKey(owner), owner);
        }

        return [...owners.values()];
      }),
    uncopied: () =>
      Effect.sync(() => {
        const copied = new Set([...sources.values()].map(ownerKey));

        return (options.memories ?? []).flatMap(({ archived, ...owner }) =>
          archived || copied.has(ownerKey(owner)) ? [] : [owner],
        );
      }),
  };

  return {
    mirror,
    sources: () => [...sources.values()],
    rows: () => [...facts.values()],
    /** How many times a whole memory was copied. */
    writes: () => writes,
  };
}
