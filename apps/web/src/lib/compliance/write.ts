import { syncedWrite, type WriteBody } from "../sync-collections.ts";

/**
 * Picks the listed columns from a change set as they are, so a PATCH never sends read-only
 * columns and keeps numbers, booleans, lists and nulls. Unchanged fields stay out: a true patch.
 */
export function patchOf<R, K extends keyof R & string>(changes: Partial<R>, columns: readonly K[]) {
  const body: Partial<Pick<R, K>> = {};

  for (const column of columns) {
    const value = changes[column];

    if (value !== undefined) body[column] = value;
  }

  return body;
}

/** `archived_at` set or cleared becomes the API's `archived` flag. */
export function archivedFlag(changes: { readonly archived_at?: string | null }) {
  return changes.archived_at === undefined ? {} : { archived: changes.archived_at !== null };
}

/** The part of an Electric collection a write waits on. */
export interface TxCollection {
  readonly utils: { awaitTxId(txid: number): Promise<boolean> };
  preload(): Promise<void>;
}

/**
 * Calls a compliance write endpoint and waits until its txid arrives in `collection`, so the
 * change counts as saved only once the synced row shows it.
 */
export async function writeAndAwait(
  collection: TxCollection,
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: WriteBody,
) {
  // The collection may have no reader yet (a create sheet linking controls): start its sync,
  // or the txid would never arrive.
  void collection.preload();

  const { txid } = await syncedWrite(path, method, body);

  await collection.utils.awaitTxId(txid);

  return txid;
}

/** A file as the API takes it: its name and its bytes as base64. */
export async function fileBody(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";

  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }

  return { filename: file.name, data: btoa(binary) };
}
