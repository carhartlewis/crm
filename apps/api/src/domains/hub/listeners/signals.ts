import { ADAPTER_EVENTS, adaptersFor } from "@comp/compliance/adapters";
import { SOURCE_KINDS, type SourceKind } from "@comp/core/compliance";
import { Effect } from "effect";
import type { Listener } from "../listener.ts";
import { step } from "./run.ts";
import { eventSources } from "./sources-pg.ts";

/**
 * `signals` (spec 8.4): every event an adapter lists names the sources it changes, by its ids or a
 * fixed lookup of current rows (`related`); each source is refreshed through `SignalWriter`,
 * which locks it, upserts its rows and voids the rest. Its reconcile refreshes every source of
 * every kind, and the sources that are gone (spec 8.8).
 */
export const signals: Listener = {
  id: "signals",
  version: 4,
  events: ADAPTER_EVENTS,
  emits: ["control_signal.changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step(
      "signals",
      Effect.gen(function* () {
        const done = new Set<string>();
        const sources: { kind: SourceKind; id: string }[] = [];

        // In the delivery's transaction, in order.
        for (const event of events) {
          for (const adapter of adaptersFor(event.type)) {
            for (const id of yield* eventSources(ctx.tx, ctx.workspaceId, adapter, event)) {
              const key = `${adapter.kind}:${id}`;

              if (done.has(key)) continue;

              done.add(key);
              sources.push({ kind: adapter.kind, id });
            }
          }
        }

        // One source lock at a time.
        for (const source of sources) {
          yield* ctx.writers.signals.refresh(ctx, source.kind, source.id);
        }
      }),
    ),
  reconcile: (_workspaceId, ctx) =>
    step(
      "signals",
      Effect.gen(function* () {
        // One kind after another.
        for (const kind of SOURCE_KINDS) yield* ctx.writers.signals.refreshKind(ctx, kind);
      }),
    ),
};
