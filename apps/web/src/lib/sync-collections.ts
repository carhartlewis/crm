import { registerSynced } from "./synced.ts";

/**
 * Shared plumbing for Electric-synced collections (ADR 0012). Imported only by collection
 * modules, which load with the pages that use them, never in cold entry.
 */

/**
 * Postgres sends `timestamptz` as text ("2026-11-26 23:53:53.944+00"), which `Date` doesn't parse
 * everywhere. Rows keep ISO strings, the same as optimistic rows.
 */
export function isoTimestamp(value: string) {
  const parsed = new Date(value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));

  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

/** A JSON value a write body holds. */
export type WriteValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly WriteValue[]
  | { readonly [key: string]: WriteValue };

/** A JSON write body: the fields an endpoint in `@comp/core/api` accepts. */
export type WriteBody = { readonly [key: string]: WriteValue };

/** What every synced write answers: its txid, and the new row's id for creates. */
export interface SyncedWrite {
  readonly txid: number;
  readonly id: string | undefined;
}

/**
 * A write's txid, checked at runtime (the JSON may lack it whatever its type says): without one,
 * the stream would wait for a change that never comes.
 */
export function checkedTxid(txid: number) {
  if (!Number.isSafeInteger(txid)) throw new Error("The server returned no transaction id");

  return Number(txid);
}

/**
 * Calls a write endpoint. The caller awaits `txid` in the collection's stream, so the change
 * counts as saved only once the synced row shows it.
 */
export async function syncedWrite(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: WriteBody,
): Promise<SyncedWrite> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const failure: { message?: unknown } = await response.json().catch(() => ({}));

    throw new Error(
      String(failure.message) === failure.message
        ? failure.message
        : "The change couldn't be saved",
    );
  }

  const result: { txid?: unknown; id?: unknown } = await response.json();

  if (!Number.isSafeInteger(result.txid)) throw new Error("The server returned no transaction id");

  return {
    txid: Number(result.txid),
    id: String(result.id) === result.id ? result.id : undefined,
  };
}

/**
 * One collection per workspace, created on first use, so switching workspace never shows another
 * workspace's rows. Registers with `releaseSynced`: a switch stops the others, sign-out all.
 */
export function perWorkspace<
  C extends { cleanup(options?: { dependents?: boolean }): Promise<void> },
>(create: (workspaceId: string) => C) {
  const collections = new Map<string, C>();

  registerSynced(async (keep) => {
    const released = [...collections].filter(([workspaceId]) => workspaceId !== keep);

    for (const [workspaceId] of released) collections.delete(workspaceId);

    await Promise.all(released.map(([, collection]) => collection.cleanup({ dependents: true })));
  });

  return (workspaceId: string): C => {
    let collection = collections.get(workspaceId);

    if (!collection) {
      collection = create(workspaceId);
      collections.set(workspaceId, collection);
    }

    return collection;
  };
}

/** The part of a collection `perRecord` watches: it forgets one that garbage collection cleaned up. */
export interface RecordCollection {
  cleanup(options?: { dependents?: boolean }): Promise<void>;
  on(event: "status:cleaned-up", callback: () => void): () => void;
}

/**
 * One collection per workspace and record (such as one workflow run's details), created on first
 * use. Nothing subscribed to it for `gcTime` cleans it up, as for any collection, and then it is
 * forgotten here, so a record that is no longer viewed stops syncing and holds no memory. Like
 * `perWorkspace`, a workspace switch releases the other workspaces' collections, sign-out all.
 */
export function perRecord<C extends RecordCollection>(
  create: (workspaceId: string, recordId: string) => C,
) {
  const collections = new Map<string, { readonly workspaceId: string; readonly collection: C }>();

  registerSynced(async (keep) => {
    const released = [...collections].filter(([, entry]) => entry.workspaceId !== keep);

    for (const [key] of released) collections.delete(key);

    await Promise.all(released.map(([, entry]) => entry.collection.cleanup({ dependents: true })));
  });

  return (workspaceId: string, recordId: string): C => {
    const key = `${workspaceId}\u0000${recordId}`;
    const known = collections.get(key);

    if (known) return known.collection;

    const collection = create(workspaceId, recordId);

    collections.set(key, { workspaceId, collection });

    const stop = collection.on("status:cleaned-up", () => {
      stop();

      if (collections.get(key)?.collection === collection) collections.delete(key);
    });

    return collection;
  };
}
