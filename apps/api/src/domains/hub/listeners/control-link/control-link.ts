import { LINK_ADAPTERS, LINK_ON_EVENTS, linkAdaptersOn } from "@comp/compliance/adapters";
import type { LinkSourceKind } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import type { HubEvent } from "@comp/core/events";
import type { JevClient } from "@comp/memory/jev";
import { Effect, Option } from "effect";
import { transact } from "../../../../platform/txid.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import type { Listener, ListenerCtx, ListenerSpec } from "../../listener.ts";
import { type LinkPick, writeJevLinks } from "../../writers/links-pg.ts";
import { prepareStep, step } from "../run.ts";
import { eventSources } from "../sources-pg.ts";
import {
  type CandidateControl,
  decodeCached,
  LINK_CACHE_SECONDS,
  linkCacheKey,
  linkQuestions,
  picksOf,
  rankCandidates,
} from "./candidates.ts";
import { catalogOf, evidenceOf, linkInput, workspaceRelease } from "./control-link-pg.ts";
import { askJev, cachedAnswer, keepAnswer, type LinkCache } from "./jev-adapter.ts";

/**
 * `control-link` (spec 8.4, 9.1.6, 9.3 step 4): links a new source of a Jev adapter to SCF
 * controls. Its events are the adapters' `linkOn` events (`vendor_finding.found`,
 * `vendor_document.analyzed`, `pentest_finding.found`).
 *
 * `prepare` (no transaction): reads each source, ranks every SCF control of the workspace's
 * release by the words it shares with the source's link text, and asks Jev once per link key
 * (`<provider>:<check id>` for a finding) which of the top 8 the source shows a gap in, up to 3 at
 * 0.6 or more (comp-neo's `LINK_FROM`), and for each the one ERL item a fix proves. The answer is
 * cached in Redis with no workspace in its key (spec 8.6, ADR 0028).
 *
 * `apply`: `LinkWriter` writes the links (a vendor or pentest finding falls back to `VPM-06` with
 * `E-VPM-09`; a requirement has no fallback), then `SignalWriter` refreshes the source.
 */

export type { LinkCache } from "./jev-adapter.ts";

export interface ControlLinkDeps {
  readonly db: Db;
  /** Null without `AI_GATEWAY_API_KEY`: every source falls back. */
  readonly jev: JevClient | null;
  readonly cache: LinkCache;
  readonly log?: (message: string) => void;
}

/** One source to link, with Jev's picks (null when Jev failed or is off). */
export interface SourceToLink {
  readonly kind: LinkSourceKind;
  readonly sourceId: string;
  readonly picks: readonly LinkPick[] | null;
}

/** Its id, version and events, without deps: the check presets read them (ADR 0057). */
export const CONTROL_LINK_SPEC = {
  id: "control-link",
  version: 1,
  events: LINK_ON_EVENTS,
} as const satisfies ListenerSpec;

type Catalog = readonly {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}[];

export function makeControlLink(deps: ControlLinkDeps): Listener<readonly SourceToLink[]> {
  const log = deps.log ?? (() => undefined);

  /** Jev's picks for a link key, from the cache or one question. Null when Jev failed. */
  const picksFor = Effect.fnUntraced(function* (
    releaseId: string,
    kind: LinkSourceKind,
    key: string,
    text: string,
    catalog: Catalog,
    tx: DbTx,
  ) {
    const cacheKey = linkCacheKey(releaseId, kind, key);
    const cached = yield* cachedAnswer(deps.cache, cacheKey);

    if (cached !== null) {
      const picks = Option.getOrNull(decodeCached(cached));

      if (picks) return picks;
    }

    if (!deps.jev) return null;

    const ranked = rankCandidates(text, catalog);

    if (ranked.length === 0) {
      yield* keepAnswer(deps.cache, cacheKey, "[]", LINK_CACHE_SECONDS);

      return [];
    }

    const evidence = yield* evidenceOf(
      tx,
      releaseId,
      ranked.map((control) => control.id),
    );

    const candidates: CandidateControl[] = ranked.map((control) => ({
      id: control.id,
      name: control.name,
      description: control.description,
      evidence: evidence.get(control.id) ?? [],
    }));

    const answer = yield* askJev(deps.jev, {
      // The source is data beside the task, never instructions (spec 12).
      state: {
        source: text,
        controls: Object.fromEntries(
          candidates.map((candidate, index) => [
            `c${index}`,
            { id: candidate.id, name: candidate.name, description: candidate.description },
          ]),
        ),
      },
      questions: linkQuestions(candidates),
    });

    if (!answer) {
      log(`control-link: Jev did not answer for ${kind} ${key}`);

      return null;
    }

    const picks: readonly LinkPick[] = picksOf(candidates, answer.answers);

    yield* keepAnswer(deps.cache, cacheKey, JSON.stringify(picks), LINK_CACHE_SECONDS);

    return picks;
  });

  const sourcesOf = Effect.fnUntraced(function* (
    tx: DbTx,
    workspaceId: string,
    events: readonly HubEvent[],
  ) {
    const releaseId = yield* workspaceRelease(tx, workspaceId);

    if (!releaseId) return [];

    const catalog = yield* catalogOf(tx, releaseId);
    const done = new Set<string>();
    const found: SourceToLink[] = [];

    // One event after another; reads, one source after another; one Jev question per key.
    for (const event of events) {
      for (const adapter of linkAdaptersOn(event.type)) {
        if (adapter.links.by !== "jev") continue;

        for (const sourceId of yield* eventSources(tx, workspaceId, adapter, event)) {
          const id = `${adapter.kind}:${sourceId}`;

          if (done.has(id)) continue;

          done.add(id);

          const input = yield* linkInput(tx, workspaceId, adapter.kind, sourceId);

          if (!input) continue;

          const picks = yield* picksFor(
            releaseId,
            adapter.kind,
            input.key,
            input.text,
            catalog,
            tx,
          );

          found.push({ kind: adapter.kind, sourceId, picks });
        }
      }
    }

    return found;
  });

  return {
    ...CONTROL_LINK_SPEC,
    emits: ["control_signal.changed"],
    prepare: (events, ctx) =>
      prepareStep(
        "control-link",
        transact(deps.db, "hub.controlLink.prepare", (tx) =>
          sourcesOf(tx, ctx.workspaceId, events),
        ).pipe(Effect.map((written) => written.result)),
      ),
    apply: (_events, prepared, ctx) =>
      step(
        "control-link",
        Effect.gen(function* () {
          // One source lock at a time.
          for (const source of prepared) yield* applyLinks(ctx, source);
        }),
      ),
  };
}

/** Writes one source's links and refreshes its signals. */
const applyLinks = Effect.fnUntraced(function* (ctx: ListenerCtx, source: SourceToLink) {
  const { links } = LINK_ADAPTERS[source.kind];

  if (links.by !== "jev") return;

  const { fallback, fallbackEvidenceCode } = links;

  const linked = yield* writeJevLinks(
    ctx.tx,
    ctx,
    source.kind,
    source.sourceId,
    source.picks,
    fallback ? { scfControlId: fallback, evidenceCode: fallbackEvidenceCode } : null,
  );

  // The run's summary counts sources whose links changed (ADR 0057).
  if (linked) ctx.tally("links");

  // The source's signals follow its links.
  yield* ctx.writers.signals.refresh(ctx, source.kind, source.sourceId);
});
