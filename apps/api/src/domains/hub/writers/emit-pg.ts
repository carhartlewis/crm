import type { HubEventInput } from "@comp/core/events";
import { storeCall } from "../../../platform/failures.ts";

/**
 * What a hub writer needs besides its transaction: the workspace, the time of the delivery, and
 * `emit`, which records its events in the same transaction. A listener passes its `ctx`, whose
 * `emit` is a Promise in the listener contract (`@comp/core/events/listener`); an API service
 * that calls a writer as a library function passes its own recorder (spec 5.6). Writers call
 * `emit` only through `emitEvent`.
 */
export interface WriteScope {
  readonly workspaceId: string;
  readonly now: Date;
  readonly emit: (event: HubEventInput) => Promise<void>;
  /** Warnings, such as a signal with no evidence item to prove. */
  readonly log?: (message: string) => void;
}

/**
 * Records `event` through the scope's `emit`, in the scope's transaction, as one named effect. A
 * listener's `emit` refuses a type the listener does not declare with a `ListenerError`: the
 * `StoreError` keeps it as its cause, and the listener's step hands it on.
 */
export const emitEvent = (scope: Pick<WriteScope, "emit">, event: HubEventInput) =>
  storeCall("hub.emit", () => scope.emit(event));
