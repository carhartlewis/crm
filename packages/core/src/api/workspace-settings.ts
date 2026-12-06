import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { RecordErrors, TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** A workspace's CRM settings (ADR 0024); the row also syncs (`WORKSPACE_SETTINGS_SYNC_PATH`). */
export const WorkspaceSettings = Schema.Struct({ reporting_currency: Schema.String });

/**
 * The reporting currency: totals add deals' amounts converted into it. Changing it converts every
 * open deal again in the same transaction.
 */
export class WorkspaceSettingsApi extends HttpApiGroup.make("workspaceSettings")
  .add(
    HttpApiEndpoint.put("saveProfile", "/company-fields", {
      payload: Schema.Struct({
        workspaceId: Schema.String,
        key: Schema.Literals(["industry", "employee_count", "city", "country"]),
        options: Schema.NullOr(Schema.Array(Schema.String)),
        previous: Schema.NullOr(Schema.Array(Schema.String)),
        rename: Schema.optional(Schema.Struct({ from: Schema.String, to: Schema.String })),
      }),
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.get("get", "/", { success: WorkspaceSettings, error: RecordErrors }),
    HttpApiEndpoint.put("save", "/", {
      payload: WorkspaceSettings,
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/workspace-settings") {}
