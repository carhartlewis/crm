import type { Row } from "@electric-sql/client";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection } from "@tanstack/react-db";
import { isoTimestamp, perRecord, perWorkspace } from "./sync-collections.ts";

/** A read-only synced collection per workspace, with the workspace in the shape URL. */
export function readOnly<R extends Row<unknown> & { readonly id: string }>(
  name: string,
  path: string,
) {
  return readOnlyBy<R>(name, path, (row) => row.id);
}

/**
 * A read-only synced collection keyed by `key`, for a join table whose primary key is its two
 * ids (`requirement_control`, `risk_control`).
 */
export function readOnlyBy<R extends Row<unknown>>(
  name: string,
  path: string,
  key: (row: R) => string,
) {
  return perWorkspace((workspaceId: string) =>
    createCollection(
      electricCollectionOptions<R>({
        id: `${name}:${workspaceId}`,
        getKey: key,
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
        shapeOptions: {
          url: new URL(path, window.location.origin).href,
          params: { workspace: workspaceId },
          parser: { timestamptz: isoTimestamp },
        },
      }),
    ),
  );
}

/** A detail subscription stays warm briefly when its last viewer closes. */
export function readRecord<R extends { readonly id: string }>(
  name: string,
  path: string,
  parameter: "record" | "run",
) {
  return perRecord((workspaceId: string, recordId: string) =>
    createCollection(
      electricCollectionOptions<R>({
        id: `${name}:${workspaceId}:${recordId}`,
        getKey: (row) => row.id,
        gcTime: 15_000,
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Electric collection option.
        shapeOptions: {
          url: new URL(path, window.location.origin).href,
          params:
            parameter === "run"
              ? { workspace: workspaceId, run: recordId }
              : { workspace: workspaceId, record: recordId },
          parser: { timestamptz: isoTimestamp },
        },
      }),
    ),
  );
}
