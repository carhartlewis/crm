/**
 * Whether a shared chat's running turn waits on its starter (ADR 0066). A reader's history keeps
 * eve's `turn.paused` but not the prompt it waits on, so eve's projection still shows the turn
 * running. eve announces nothing when the turn goes on: its next model run, call or delivery does.
 */

import type { SessionStreamEvent } from "eve/client";

/** Events that show a paused turn going on again. */
const GOES_ON: ReadonlySet<string> = new Set([
  "delivery.consumed",
  "model.requested",
  "model.started",
  "content.delta",
  "call.requested",
  "call.started",
  "task.started",
  "turn.settled",
]);

/** Whether the reader's events leave `turnId` paused: waiting on the starter, not working. */
export function waitsOnStarter(events: readonly SessionStreamEvent[], turnId: string) {
  let paused = false;

  for (const event of events) {
    if (event.type === "turn.paused") paused = event.data.turnId === turnId || paused;
    else if (GOES_ON.has(event.type)) paused = false;
  }

  return paused;
}
