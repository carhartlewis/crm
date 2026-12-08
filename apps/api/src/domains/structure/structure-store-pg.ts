import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { controlWrites } from "./structure-controls-pg.ts";
import { evidenceWrites } from "./structure-evidence-pg.ts";
import { frameworkWrites } from "./structure-frameworks-pg.ts";
import { linkWrites } from "./structure-links-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * The Postgres adapter of `StructureStore` (ADR 0067): each write is one compliance transaction
 * with its event, and recomputes what it touched through the hub's writers as a library.
 */
export const pgStructureStore = (deps: ComplianceDeps): StructureStoreService => ({
  ...frameworkWrites(deps),
  ...linkWrites(deps),
  ...controlWrites(deps),
  ...evidenceWrites(deps),
});
