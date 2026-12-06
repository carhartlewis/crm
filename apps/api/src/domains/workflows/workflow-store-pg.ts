import type { Kv } from "@comp/core/kv";
import type { Pool } from "pg";
import { pgPresetStore } from "./store/presets-pg.ts";
import { pgReaperStore } from "./store/reaper-pg.ts";
import { pgRunStore } from "./store/runs-pg.ts";
import { pgStepStore } from "./store/steps-pg.ts";
import type { WorkflowStoreService } from "./workflow-store.ts";

export { triggerOf } from "./store/rows-pg.ts";

export {
  createdFrom,
  type Db,
  insertRunRows,
  listeningFrom,
  many,
  type Param,
  transaction,
  workflowsWithVersions,
} from "./store/sql-pg.ts";

/**
 * The workflow store on Postgres (spec 7), with raw SQL over the shared pool: the engine needs
 * conditional updates, `FOR UPDATE SKIP LOCKED` and ON CONFLICT on partial indexes. Each method is
 * one named effect (`storeCall`) that fails with a `StoreError` (ADR 0062). Provisioning marks
 * live in Redis.
 */
export function pgWorkflowStore(
  pool: Pool,
  kv: Pick<Kv, "get" | "set">,
  newEventId: () => string,
): WorkflowStoreService {
  return {
    ...pgRunStore(pool, newEventId),
    ...pgStepStore(pool),
    ...pgReaperStore(pool),
    ...pgPresetStore(pool, kv),
  };
}
