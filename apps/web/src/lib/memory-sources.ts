import { MEMORY_SOURCES_SYNC_PATH } from "@crm/core/api";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection } from "@tanstack/react-db";
import { isoTimestamp, perWorkspace } from "./sync-collections.ts";

/**
 * A copied memory source as Electric syncs it (ADR 0037): what a memory was read from, without
 * its text (the source sheet loads that). Read-only: the API copies sources from Supermemory;
 * members change memory through `/api/memory/*`. A type alias, not an interface: TanStack DB rows
 * need an implicit index signature.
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
    }),
  );
}

/**
 * The workspace's copied sources: its own and every company's, contact's and deal's. Graphs read
 * one memory's rows with `useLiveQuery` filtered to its record.
 */
export const memorySourcesCollection = perWorkspace(createMemorySourcesCollection);
