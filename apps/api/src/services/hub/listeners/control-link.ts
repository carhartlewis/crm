import { LINK_ADAPTERS, LINK_ON_EVENTS, linkAdaptersOn } from "@comp/compliance/adapters";
import type { LinkSourceKind } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import type { HubEvent } from "@comp/core/events";
import type { JevClient, JevQuestions } from "@comp/memory/jev";
import { Effect, Option, Schema } from "effect";
import type { DbTx } from "../../txid.ts";
import { linkSourceReaders, sourcesOfEvent } from "../../vendor-findings-sources.ts";
import { ListenerError, type Listener, type ListenerCtx, type ListenerSpec } from "../listener.ts";
import { type LinkPick, writeJevLinks } from "../writers/links.ts";
import { step } from "./run.ts";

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

/** At or above this chance a control is linked (comp-neo `classification.ts`). */
export const LINK_FROM = 0.6;

/** Most candidate controls Jev chooses from. */
export const MAX_CANDIDATES = 8;

/** Most controls Jev links one source to. */
export const MAX_LINKS = 3;

/** How long a Jev answer is kept (spec 8.6). */
export const LINK_CACHE_SECONDS = 30 * 24 * 3600;

const JEV_TIMEOUT_MS = 10_000;

export interface CandidateControl {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The control's ERL items. */
  readonly evidence: readonly { readonly id: string; readonly artifact: string }[];
}

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3),
  );

/**
 * Ranks controls by the words they share with the text, the best first; the ranking only picks
 * candidates, Jev decides the link (comp-neo's `rankCandidates`).
 */
export function rankCandidates<C extends Pick<CandidateControl, "id" | "name" | "description">>(
  text: string,
  controls: readonly C[],
  max = MAX_CANDIDATES,
): C[] {
  const wanted = words(text);

  return controls
    .flatMap((control) => {
      const have = words(`${control.name} ${control.description}`);
      const score = [...wanted].filter((word) => have.has(word)).length;

      return score > 0 ? [{ control, score }] : [];
    })
    .toSorted(
      (left, right) => right.score - left.score || left.control.id.localeCompare(right.control.id),
    )
    .slice(0, max)
    .map((ranked) => ranked.control);
}

/** One question per candidate (is it a gap there?) and, when it has items, which item a fix proves. */
export function linkQuestions(candidates: readonly CandidateControl[]): JevQuestions {
  const questions: Record<string, JevQuestions[string]> = {};

  candidates.forEach((candidate, index) => {
    questions[`link_c${index}`] = {
      type: "boolean",
      instructions: `Does \`source\` show that the security control \`controls.c${index}\` is not met? Answer yes only when the source is clearly evidence about that control.`,
      criteria: {
        true: `\`source\` is direct evidence about \`controls.c${index}\`: fixing it is part of meeting that control.`,
        false: `\`source\` is about something else, or only loosely related to \`controls.c${index}\`.`,
      },
    };

    if (candidate.evidence.length > 0) {
      questions[`item_c${index}`] = {
        type: "choice",
        instructions: `Which evidence item of \`controls.c${index}\` would a fix of \`source\` prove?`,
        criteria: {
          ...Object.fromEntries(
            candidate.evidence.map((item, itemIndex) => [`e${itemIndex}`, item.artifact]),
          ),
          none: "No evidence item here is what a fix of the source proves.",
        },
      };
    }
  });

  return questions;
}

/** Jev's answers to the picks: up to 3 controls at 0.6 or more, each with its item or none. */
export function picksOf(
  candidates: readonly CandidateControl[],
  answers: Readonly<
    Record<
      string,
      { readonly type: string; readonly probability: number; readonly choice?: string }
    >
  >,
): LinkPick[] {
  return candidates
    .flatMap((candidate, index) => {
      const link = answers[`link_c${index}`];

      if (link?.type !== "boolean" || link.probability < LINK_FROM) return [];

      const item = answers[`item_c${index}`];
      const chosen = item?.type === "choice" ? /^e(\d+)$/.exec(item.choice ?? "")?.[1] : undefined;
      const evidence = chosen === undefined ? undefined : candidate.evidence[Number(chosen)];

      return [
        {
          scfControlId: candidate.id,
          confidence: Math.round(link.probability * 1000) / 1000,
          evidenceCode: evidence?.id ?? null,
        },
      ];
    })
    .toSorted(
      (left, right) =>
        (right.confidence ?? 0) - (left.confidence ?? 0) ||
        left.scfControlId.localeCompare(right.scfControlId),
    )
    .slice(0, MAX_LINKS);
}

const CachedPicks = Schema.Array(
  Schema.Struct({
    scfControlId: Schema.String,
    confidence: Schema.NullOr(Schema.Number),
    evidenceCode: Schema.NullOr(Schema.String),
  }),
);

const decodeCached = Schema.decodeUnknownOption(Schema.fromJsonString(CachedPicks));

/** The Redis key of a Jev answer (spec 8.6), under the KV's `comp` prefix. */
export const linkCacheKey = (releaseId: string, kind: LinkSourceKind, key: string) =>
  `jev:link:${releaseId}:${kind}:${key}`;

export interface LinkCache {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (key: string, value: string, ttlSeconds: number) => Promise<void>;
}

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

/** The release whose controls a workspace links to: its adopted release, else the newest. */
export async function workspaceRelease(tx: DbTx, workspaceId: string) {
  const framework = await tx.orm.public.Framework.where({ workspaceId, status: "active" })
    .select("releaseId")
    .orderBy((row) => row.adoptedAt.desc())
    .first();

  if (framework) return framework.releaseId;

  const release = await tx.orm.public.ScfRelease.where({ status: "published" })
    .orderBy((row) => row.publishedAt.desc({ nulls: "last" }))
    .select("id")
    .first();

  return release?.id ?? null;
}

async function catalogOf(tx: DbTx, releaseId: string) {
  return tx.orm.public.ScfControl.where({ releaseId })
    .select("id", "name", "description")
    .orderBy((row) => row.id.asc())
    .all();
}

async function evidenceOf(tx: DbTx, releaseId: string, controlIds: readonly string[]) {
  if (controlIds.length === 0) return new Map<string, CandidateControl["evidence"]>();

  const links = await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
    .where((row) => row.controlId.in([...controlIds]))
    .select("erlId", "controlId")
    .all();

  const requests =
    links.length === 0
      ? []
      : await tx.orm.public.ScfEvidenceRequest.where({ releaseId })
          .where((row) => row.id.in([...new Set(links.map((link) => link.erlId))]))
          .select("id", "artifact")
          .all();

  const byId = new Map(requests.map((request) => [request.id, request]));
  const map = new Map<string, { id: string; artifact: string }[]>();

  for (const link of links.toSorted((a, b) => a.erlId.localeCompare(b.erlId))) {
    const request = byId.get(link.erlId);

    if (!request) continue;

    map.set(link.controlId, [...(map.get(link.controlId) ?? []), request]);
  }

  return map;
}

/** What Jev reads about a source and the key its answer is kept under; null when it is gone. */
async function linkInput(
  tx: DbTx,
  workspaceId: string,
  kind: LinkSourceKind,
  sourceId: string,
): Promise<{ readonly key: string; readonly text: string } | null> {
  switch (kind) {
    case "vendor_finding": {
      const { links } = LINK_ADAPTERS.vendor_finding;
      const state = await linkSourceReaders.vendor_finding.read(tx, workspaceId, sourceId);

      return state && links.by === "jev"
        ? { key: links.linkKey(state), text: links.linkText(state) }
        : null;
    }

    case "vendor_requirement": {
      const { links } = LINK_ADAPTERS.vendor_requirement;
      const state = await linkSourceReaders.vendor_requirement.read(tx, workspaceId, sourceId);

      return state && links.by === "jev"
        ? { key: links.linkKey(state), text: links.linkText(state) }
        : null;
    }

    case "pentest_finding": {
      const { links } = LINK_ADAPTERS.pentest_finding;
      const state = await linkSourceReaders.pentest_finding.read(tx, workspaceId, sourceId);

      return state && links.by === "jev"
        ? { key: links.linkKey(state), text: links.linkText(state) }
        : null;
    }
  }
}

/** Its id, version and events, without deps: the check presets read them (ADR 0057). */
export const CONTROL_LINK_SPEC = {
  id: "control-link",
  version: 1,
  events: LINK_ON_EVENTS,
} as const satisfies ListenerSpec;

export function makeControlLink(deps: ControlLinkDeps): Listener<readonly SourceToLink[]> {
  const log = deps.log ?? (() => undefined);

  /** Jev's picks for a link key, from the cache or one question. Null when Jev failed. */
  async function picksFor(
    releaseId: string,
    kind: LinkSourceKind,
    key: string,
    text: string,
    catalog: readonly {
      readonly id: string;
      readonly name: string;
      readonly description: string;
    }[],
    tx: DbTx,
  ): Promise<readonly LinkPick[] | null> {
    const cacheKey = linkCacheKey(releaseId, kind, key);
    const cached = await deps.cache.get(cacheKey);

    if (cached !== null) {
      const picks = Option.getOrNull(decodeCached(cached));

      if (picks) return picks;
    }

    if (!deps.jev) return null;

    const ranked = rankCandidates(text, catalog);

    if (ranked.length === 0) {
      await deps.cache.set(cacheKey, "[]", LINK_CACHE_SECONDS);

      return [];
    }

    const evidence = await evidenceOf(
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

    const answer = await deps.jev
      .decide(
        {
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
        },
        AbortSignal.timeout(JEV_TIMEOUT_MS),
      )
      .catch(() => null);

    if (!answer) {
      log(`control-link: Jev did not answer for ${kind} ${key}`);

      return null;
    }

    const picks = picksOf(candidates, answer.answers);

    await deps.cache.set(cacheKey, JSON.stringify(picks), LINK_CACHE_SECONDS);

    return picks;
  }

  async function sourcesOf(tx: DbTx, workspaceId: string, events: readonly HubEvent[]) {
    const releaseId = await workspaceRelease(tx, workspaceId);

    if (!releaseId) return [];

    const catalog = await catalogOf(tx, releaseId);
    const done = new Set<string>();
    const found: SourceToLink[] = [];

    for (const event of events) {
      for (const adapter of linkAdaptersOn(event.type)) {
        if (adapter.links.by !== "jev") continue;

        // oxlint-disable-next-line no-await-in-loop -- one event after another.
        for (const sourceId of await sourcesOfEvent(tx, workspaceId, adapter, event)) {
          const id = `${adapter.kind}:${sourceId}`;

          if (done.has(id)) continue;

          done.add(id);

          // oxlint-disable-next-line no-await-in-loop -- reads, one source after another.
          const input = await linkInput(tx, workspaceId, adapter.kind, sourceId);

          if (!input) continue;

          // oxlint-disable-next-line no-await-in-loop -- one Jev question per key, in order.
          const picks = await picksFor(releaseId, adapter.kind, input.key, input.text, catalog, tx);

          found.push({ kind: adapter.kind, sourceId, picks });
        }
      }
    }

    return found;
  }

  return {
    ...CONTROL_LINK_SPEC,
    emits: ["control_signal.changed"],
    prepare: (events, ctx) =>
      Effect.tryPromise({
        try: () => deps.db.transaction((tx) => sourcesOf(tx, ctx.workspaceId, events)),
        catch: (cause) =>
          new ListenerError({
            code: "upstream",
            message: `control-link: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      }),
    apply: (_events, prepared, ctx) =>
      step("control-link", async () => {
        for (const source of prepared) {
          // oxlint-disable-next-line no-await-in-loop -- one source lock at a time.
          await applyLinks(ctx, source);
        }
      }),
  };
}

/** Writes one source's links and refreshes its signals. */
async function applyLinks(ctx: ListenerCtx, source: SourceToLink) {
  const { links } = LINK_ADAPTERS[source.kind];

  if (links.by !== "jev") return;

  const { fallback, fallbackEvidenceCode } = links;

  const linked = await writeJevLinks(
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
  await ctx.writers.signals.refresh(ctx, source.kind, source.sourceId);
}
