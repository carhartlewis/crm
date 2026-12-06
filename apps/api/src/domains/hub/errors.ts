/** The hub's own failures (ADR 0062). Listener failures are `ListenerError`s of the contract. */
import { Schema } from "effect";

/** A delivery row lost its lease while `apply` ran: its transaction rolls back (spec 8.7). */
export class LeaseLost extends Schema.TaggedError<LeaseLost>()("LeaseLost", {}) {}
