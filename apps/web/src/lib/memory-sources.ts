import { MEMORY_SOURCES_SYNC_PATH } from "@comp/core/api";
import { copiedSourceId, newNoteSourceId, storeSourceId } from "@comp/core/memory";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection } from "@tanstack/react-db";
import { Option, Schema } from "effect";
import { type MemoryTarget, recordOf } from "./memory.ts";
import { isoTimestamp, perWorkspace, syncedWrite, type WriteBody } from "./sync-collections.ts";

/**
 * A copied memory source as Electric syncs it (ADR 0037): what a memory was read from, without
 * its text (the source sheet loads that). The API copies sources from Supermemory; a member's
 * note is the one insert (`addNote`), and other changes go through `/api/memory/*`. A type alias,
 * not an interface: TanStack DB rows need an implicit index signature.
 */
export type MemorySourceRow = {
  readonly id: string;
  readonly workspace_id: string;
  /** The record the memory is about: at most one is set, none for the workspace's own memory. */
  readonly company_id: string | null;
  readonly contact_id: string | null;
  readonly deal_id: string | null;
  /** The store's source kind, such as `website_research` or `member_note`; `source` when none. */
  readonly kind: string;
  readonly title: string;
  readonly summary: string | null;
  readonly status: "processing" | "done" | "failed";
  readonly created_at: string;
  readonly updated_at: string;
};

/**
 * A member's note as its optimistic row: the id the API will copy it under (the record's id, or
 * the workspace's, in front of `noteId`), processing until the store has read it.
 */
export function noteRow(note: {
  readonly workspaceId: string;
  readonly target: MemoryTarget;
  /** The store id, from `newNoteSourceId`. */
  readonly noteId: string;
  /** The signed-in member's name, as the API titles the note. */
  readonly author: string | null;
  readonly now: Date;
}): MemorySourceRow {
  const record = recordOf(note.target);
  const at = note.now.toISOString();

  return {
    id: copiedSourceId(record?.id ?? note.workspaceId, note.noteId),
    workspace_id: note.workspaceId,
    company_id: record?.kind === "company" ? record.id : null,
    contact_id: record?.kind === "contact" ? record.id : null,
    deal_id: record?.kind === "deal" ? record.id : null,
    kind: "member_note",
    title: `Note from ${note.author ?? "a member"}`,
    summary: null,
    status: "processing",
    created_at: at,
    updated_at: at,
  };
}

/** The `POST /api/memory/notes` body for a note's row: its target, store id and text. */
export function noteBody(row: MemorySourceRow, text: string): WriteBody {
  return {
    id: storeSourceId(row.id),
    companyId: row.company_id ?? undefined,
    contactId: row.contact_id ?? undefined,
    dealId: row.deal_id ?? undefined,
    text,
  };
}

/** What a note insert carries in its metadata (`addNote`): rows sync without their text. */
const NoteMetadata = Schema.Struct({ text: Schema.String });

const decodeNoteMetadata = Schema.decodeUnknownOption(NoteMetadata);

function createMemorySourcesCollection(workspaceId: string) {
  return createCollection(
    electricCollectionOptions<MemorySourceRow>({
      id: `memory-sources:${workspaceId}`,
      getKey: (source) => source.id,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
      shapeOptions: {
        url: new URL(MEMORY_SOURCES_SYNC_PATH, window.location.origin).href,
        params: { workspace: workspaceId },
        parser: { timestamptz: isoTimestamp },
      },
      // A note shows at once and stays until its txid arrives in the stream; a refused one
      // rolls back.
      onInsert: async ({ transaction, collection }) => {
        const written = await Promise.all(
          transaction.mutations.map(({ modified, metadata }) => {
            const note = Option.getOrNull(decodeNoteMetadata(metadata));

            if (!note) throw new Error("Write a note first");

            return syncedWrite("/api/memory/notes", "POST", noteBody(modified, note.text));
          }),
        );

        await Promise.all(written.map(({ txid }) => collection.utils.awaitTxId(txid)));
      },
    }),
  );
}

/**
 * The workspace's copied sources: its own and every company's, contact's and deal's. Graphs read
 * one memory's rows with `useLiveQuery` filtered to its record.
 */
export const memorySourcesCollection = perWorkspace(createMemorySourcesCollection);

/**
 * Adds a member's note to a memory: its source shows in the graph at once, learning, and the
 * API saves it (`onInsert`). Settles once the saved row arrives through sync; rejects, rolled
 * back, when the API refuses it.
 */
export function addNote(
  workspaceId: string,
  target: MemoryTarget,
  text: string,
  author: string | null,
) {
  const row = noteRow({ workspaceId, target, noteId: newNoteSourceId(), author, now: new Date() });

  return memorySourcesCollection(workspaceId).insert(row, { metadata: { text } }).when("settled");
}
