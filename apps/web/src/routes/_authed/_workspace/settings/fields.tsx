import type { FieldEntity } from "@comp/core/fields";
import { createFileRoute } from "@tanstack/react-router";

// Spelled out, not imported: this file loads with the app, and `@comp/core/fields` would pull the
// field and record rules into cold entry. Typed as FieldEntity, so a stale value fails typecheck.
const ENTITIES: readonly FieldEntity[] = ["company", "contact", "deal"];

const isFieldEntity = (value: string): value is FieldEntity =>
  ENTITIES.some((entity) => entity === value);

export interface FieldsSearch {
  readonly entity?: FieldEntity;
}

/**
 * Custom fields of companies, contacts and deals (`?entity=`). The page is in fields.lazy.tsx.
 * The loader waits for the first snapshot of the definitions and options, so the list renders
 * with data; a dynamic import keeps TanStack DB and Electric out of cold entry.
 */
export const Route = createFileRoute("/_authed/_workspace/settings/fields")({
  validateSearch: (search: { entity?: unknown }): FieldsSearch => {
    const entity = String(search.entity ?? "");

    return isFieldEntity(entity) ? { entity } : {};
  },
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";
    const fields = await import("../../../../lib/fields.ts");

    await Promise.all([
      fields.fieldDefinitionsCollection(workspaceId).preload(),
      fields.fieldOptionsCollection(workspaceId).preload(),
    ]);

    // Fill status in each field's menu (spec 9.1): started, not awaited.
    void import("../../../../lib/synced-workflows.ts").then((workflows) =>
      Promise.all([
        workflows.workflowRunsCollection(workspaceId).preload(),
        workflows.workflowStepItemsCollection(workspaceId).preload(),
      ]),
    );
  },
});
