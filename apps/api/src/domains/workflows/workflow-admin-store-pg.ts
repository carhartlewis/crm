import type { CodeStorage } from "@comp/core/code-storage";
import type { Pool } from "pg";
import { pgAdminReads } from "./admin-store/reads-pg.ts";
import { pgAdminWrites } from "./admin-store/writes-pg.ts";
import type { WorkflowAdminStoreService } from "./workflow-admin-store.ts";

/**
 * The admin store on Postgres, with raw SQL over the shared pool, as the engine's store: drafts
 * are edited under `SELECT … FOR UPDATE`, and every write reads `pg_current_xact_id()` inside its
 * transaction so the browser can await it in the shape (ADR 0012). Each method is one named
 * effect (`storeCall`) that fails with a `StoreError` (ADR 0062).
 */
export function pgWorkflowAdminStore(
  pool: Pool,
  storage?: Pick<CodeStorage, "provision" | "commit"> | null,
): WorkflowAdminStoreService {
  return { ...pgAdminReads(pool), ...pgAdminWrites(pool, storage) };
}
