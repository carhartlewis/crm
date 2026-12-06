import type { EventType } from "@comp/core/events";
import type { ApplyCtx, HubListener } from "@comp/core/events/listener";
import type { DbTx } from "../../platform/txid.ts";
import type { HubWriters } from "./writers/index.ts";

export {
  canEmit,
  LISTENER_ERROR_CODES,
  LISTENER_ID,
  ListenerError,
  type ListenerErrorCode,
  type ListenerId,
  type PrepareCtx,
  subjectKeyOf,
} from "@comp/core/events/listener";

/**
 * The listener contract in the API (ADR 0054, spec 8.3): `apply` and `reconcile` run in a Prisma
 * transaction with the hub writers. Listeners live in `listeners/<id>.ts` and register in
 * `listeners/index.ts`.
 */
export type Listener<P = void> = HubListener<DbTx, HubWriters, P>;

/** What a listener's `apply` and `reconcile` get in the API. */
export type ListenerCtx = ApplyCtx<DbTx, HubWriters>;

/** A listener of the registry, whatever its prepared value: the hub passes it straight on. */
export type RegisteredListener = HubListener<DbTx, HubWriters, unknown>;

/**
 * A listener's id, version and events, without its deps: what a check preset is built from
 * (ADR 0057). `LISTENER_SPECS` in `listeners/index.ts` holds one per listener.
 */
export interface ListenerSpec {
  readonly id: string;
  readonly version: number;
  readonly events: readonly EventType[];
}
