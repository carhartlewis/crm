import { Schema } from "effect";
import {
  Employment,
  PersonCheckKind,
  PersonCheckStatus,
  PersonStatus,
} from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { ComplianceErrors, ComplianceFile, Time } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

export const CreatePerson = Schema.Struct({
  /** `createId("psn")`. */
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  title: Schema.optional(Text),
  department: Schema.optional(Text),
  manager_person_id: Schema.optional(Text),
  employment: Schema.optional(Employment),
  status: Schema.optional(PersonStatus),
  started_at: Schema.optional(Time),
});

export const UpdatePerson = Schema.Struct({
  name: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  title: Patchable,
  department: Patchable,
  manager_person_id: Patchable,
  employment: Schema.optional(Employment),
  status: Schema.optional(PersonStatus),
  started_at: Schema.optional(Time),
  left_at: Schema.optional(Time),
  /** Owners and admins: true archives the person, false restores them. */
  archived: Schema.optional(Schema.Boolean),
});

export const RecordPersonCheck = Schema.Struct({
  /** `createId("pck")`; the check of the same person, kind and subject is updated instead. */
  id: Schema.String,
  kind: PersonCheckKind,
  /** A policy version id, course key or device id, or null. */
  subject_id: Schema.optional(Text),
  status: PersonCheckStatus,
  decided_at: Schema.optional(Time),
  valid_until: Schema.optional(Time),
  file: Schema.optional(ComplianceFile),
});

export class PeopleApi extends HttpApiGroup.make("people")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreatePerson,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdatePerson,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("recordCheck", "/:id/checks", {
      params: { id: Schema.String },
      payload: RecordPersonCheck,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/people") {}
