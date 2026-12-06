import { Schema } from "effect";
import { ScoreUnit, Soc2Profile } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors } from "./compliance-common.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** Adopting a framework whose row is active already. */
export class AlreadyAdopted extends Schema.TaggedError<AlreadyAdopted>()(
  "AlreadyAdopted",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A framework a workspace can adopt (`@comp/compliance/frameworks`). */
export const SupportedFrameworkInfo = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  fdis: Schema.Array(Schema.String),
  scoreUnit: ScoreUnit,
  /** SOC 2 only: the profiles a workspace can put in scope. */
  profiles: Schema.optional(Schema.Array(Soc2Profile)),
});

export const AdoptFramework = Schema.Struct({
  /** A `FRAMEWORKS` key, such as `soc2`. */
  key: Schema.String,
  /** SOC 2 only; `security` is always added. */
  profiles: Schema.optional(Schema.Array(Soc2Profile)),
});

/** The adopted (or restored) framework's id and the write's txid. */
export const FrameworkAdopted = Schema.Struct({ id: Schema.String, txid: Schema.Number });

/** Frameworks (spec 6.6). Owners and admins adopt, archive, order and change profiles. */
export class FrameworksApi extends HttpApiGroup.make("frameworks")
  .add(
    HttpApiEndpoint.get("supported", "/supported", {
      success: Schema.Array(SupportedFrameworkInfo),
      error: ComplianceErrors,
    }),
    /** Adopts a framework, or restores an archived one with the same key. */
    HttpApiEndpoint.post("adopt", "/", {
      payload: AdoptFramework,
      success: FrameworkAdopted,
      error: [...ComplianceErrors, AlreadyAdopted],
    }),
    /** The order of the workspace's frameworks, first to last. */
    HttpApiEndpoint.patch("order", "/order", {
      payload: Schema.Struct({ ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: ComplianceErrors,
    }),
    /** SOC 2 only: the profiles in scope. Recomputes `requirement.scored`. */
    HttpApiEndpoint.patch("updateProfiles", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ profiles: Schema.Array(Soc2Profile) }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("archive", "/:id/archive", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/frameworks") {}
