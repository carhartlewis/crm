import { Schema } from "effect";
import { WebsiteActivity } from "../tracking/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { NoActiveWorkspace, NotFound } from "./errors.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** The workspace's website tracking: its public key, or `null` while tracking is off. */
export const TrackingSettings = Schema.Struct({ key: Schema.NullOr(Schema.String) });

const TrackingErrors = [NotFound, NoActiveWorkspace];

/**
 * Website tracking for members: turn the snippet on or off, and read a company's or contact's
 * website activity (`null` when it has no visits). The snippet's own public endpoints are raw
 * routes in apps/api (`TRACKING_COLLECT_PATH`, `TRACKING_IDENTIFY_PATH`).
 */
export class TrackingApi extends HttpApiGroup.make("tracking")
  .add(
    HttpApiEndpoint.get("settings", "/", { success: TrackingSettings, error: TrackingErrors }),
    /** Turns tracking on with a new key; keeps the existing key when it is already on. */
    HttpApiEndpoint.post("enable", "/", {
      success: Schema.Struct({ ...TrackingSettings.fields, ...TxId.fields }),
      error: TrackingErrors,
    }),
    /** Turns tracking off: the key stops working. Stored visits stay. */
    HttpApiEndpoint.delete("disable", "/", {
      success: TxId,
      error: TrackingErrors,
    }),
    HttpApiEndpoint.get("company", "/companies/:id", {
      params: { id: Schema.String },
      success: Schema.NullOr(WebsiteActivity),
      error: TrackingErrors,
    }),
    HttpApiEndpoint.get("contact", "/contacts/:id", {
      params: { id: Schema.String },
      success: Schema.NullOr(WebsiteActivity),
      error: TrackingErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/tracking") {}
