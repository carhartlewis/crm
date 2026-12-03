import type { HubEventInput } from "@comp/core/events";

/**
 * What a hub writer needs besides its transaction: the workspace, the time of the delivery, and
 * `emit`, which records its events in the same transaction. A listener passes its `ctx`; an API
 * service that calls a writer as a library function passes its own recorder (spec 5.6).
 */
export interface WriteScope {
  readonly workspaceId: string;
  readonly now: Date;
  readonly emit: (event: HubEventInput) => Promise<void>;
  /** Warnings, such as a signal with no evidence item to prove. */
  readonly log?: (message: string) => void;
}

export const sameTime = (a: Date | null, b: Date | null) =>
  a === null || b === null ? a === b : a.getTime() === b.getTime();

export const unique = <T>(values: readonly T[]) => [...new Set(values)];
