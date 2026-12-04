import { POLICY_WORKING_COPY_SYNC_PATH } from "@comp/core/api";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection } from "@tanstack/react-db";
import { perRecord } from "../sync-collections.ts";

type Row = { policy_id: string; base: string; body: string; revision: number };

export const policyWorkingCopies = perRecord((workspace: string, record: string) => {
  const [policy, base] = record.split("/");

  return createCollection(
    electricCollectionOptions<Row>({
      id: `policy-working-copy:${workspace}:${record}`,
      getKey: (row) => row.base,
      gcTime: 15_000,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Electric collection option.
      shapeOptions: {
        url: new URL(POLICY_WORKING_COPY_SYNC_PATH, window.location.origin).href,
        params: { workspace, policy, base },
      },
    }),
  );
});
