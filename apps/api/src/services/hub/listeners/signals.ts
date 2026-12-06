import { ADAPTER_EVENTS, adaptersFor } from "@comp/compliance/adapters";
import { SOURCE_KINDS, type SourceKind } from "@comp/core/compliance";
import { sourcesOfEvent } from "../../vendor-findings-sources.ts";
import type { Listener } from "../listener.ts";
import { step } from "./run.ts";

/**
 * `signals` (spec 8.4): every event an adapter lists names the sources it changes, by its ids or a
 * fixed lookup of current rows (`related`); each source is refreshed through `SignalWriter`, which locks it, upserts its rows and voids the rest. Its
 * reconcile refreshes every source of every kind, and the sources that are gone (spec 8.8).
 */
export const signals: Listener = {
  id: "signals",
  version: 4,
  events: ADAPTER_EVENTS,
  emits: ["control_signal.changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step("signals", async () => {
      const done = new Set<string>();
      const sources: { kind: SourceKind; id: string }[] = [];

      for (const event of events) {
        for (const adapter of adaptersFor(event.type)) {
          // oxlint-disable-next-line no-await-in-loop -- in the delivery's transaction, in order.
          for (const id of await sourcesOfEvent(ctx.tx, ctx.workspaceId, adapter, event)) {
            const key = `${adapter.kind}:${id}`;

            if (done.has(key)) continue;

            done.add(key);
            sources.push({ kind: adapter.kind, id });
          }
        }
      }

      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one source lock at a time.
        await ctx.writers.signals.refresh(ctx, source.kind, source.id);
      }
    }),
  reconcile: (_workspaceId, ctx) =>
    step("signals", async () => {
      for (const kind of SOURCE_KINDS) {
        // oxlint-disable-next-line no-await-in-loop -- one kind after another.
        await ctx.writers.signals.refreshKind(ctx, kind);
      }
    }),
};
