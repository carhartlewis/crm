import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable } from "./errors.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const SkillSource = Schema.Literals(["skills.sh", "custom"]);

/** A workspace skill as members see it in lists. */
export const SkillSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  source: SkillSource,
  /** The skills.sh id the copy was made from; null for custom skills. */
  sourceId: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  addedBy: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  fileCount: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export type SkillSummary = typeof SkillSummary.Type;

/** A skill with its instructions, to read before enabling it. */
export const SkillDetail = Schema.Struct({
  ...SkillSummary.fields,
  content: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number })),
});

export type SkillDetail = typeof SkillDetail.Type;

/** A skills.sh search result. */
export const SkillsShResult = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  installs: Schema.Number,
  /** This workspace already has a copy. */
  installed: Schema.Boolean,
});

export type SkillsShResult = typeof SkillsShResult.Type;

const SkillErrors = [NotFound, NoActiveWorkspace];

/** A skill just added: its id, and the transaction to await in the synced skills. */
export const AddedSkill = Schema.Struct({ id: Schema.String, txid: Schema.Number });

/** Skills shared by everyone in the active workspace. Any member can add, enable or remove one. */
export class SkillsApi extends HttpApiGroup.make("skills")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(SkillSummary), error: SkillErrors }),
    HttpApiEndpoint.get("discover", "/discover", {
      query: { q: Schema.String },
      success: Schema.Array(SkillsShResult),
      error: [...SkillErrors, UpstreamUnavailable],
    }),
    /** A skill written (or uploaded) in the CRM. It starts enabled: its author has read it. */
    HttpApiEndpoint.post("create", "/", {
      payload: Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        content: Schema.String,
      }),
      success: AddedSkill,
      error: [...SkillErrors, Invalid],
    }),
    /** Copies a skill from skills.sh into the workspace, enabled. */
    HttpApiEndpoint.post("install", "/install", {
      payload: Schema.Struct({ sourceId: Schema.String }),
      success: AddedSkill,
      error: [...SkillErrors, Invalid, UpstreamUnavailable],
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: { id: Schema.String },
      success: SkillDetail,
      error: SkillErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ enabled: Schema.Boolean }),
      success: TxId,
      error: SkillErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: SkillErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/skills") {}
