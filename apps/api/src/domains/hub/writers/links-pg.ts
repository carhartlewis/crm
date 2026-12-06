import type { AdapterLinks, SignalDraft } from "@comp/compliance/adapters";
import { Effect } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import {
  dropSourceLinks,
  type LinkRow,
  lockSourceLinks,
  writeSourceLink,
} from "./columns/link-columns-pg.ts";
import { advisoryLock } from "./columns/locks-pg.ts";
import { sameTime } from "./scope.ts";
import type { WriteScope } from "./emit-pg.ts";

/**
 * `LinkWriter` (spec 5.6, 9.1.6): the only writer of `source_control_link`. Jev's picks come from
 * the `control-link` listener; a member's edits come from `PATCH /api/control-links`, which calls
 * this writer as a library function in its own transaction. A member link wins over Jev, and a
 * link a member removed keeps its row with `removed_at`, so Jev never adds it again; only the
 * fallback comes back, when a source would otherwise have no link at all. Both take
 * the source's advisory lock, the one `SignalWriter.refresh` takes, so links and signals of one
 * source change one at a time.
 */

export type { LinkRow } from "./columns/link-columns-pg.ts";

/** One control Jev linked a source to, with the ERL item that a fix proves. */
export interface LinkPick {
  readonly scfControlId: string;
  readonly confidence: number | null;
  readonly evidenceCode: string | null;
}

/** The control a source falls back to when Jev links nothing or fails. */
export interface LinkFallback {
  readonly scfControlId: string;
  readonly evidenceCode: string | null;
}

/** The lock `SignalWriter.refresh` takes for the same source. */
const sourceLock = (workspaceId: string, kind: string, sourceId: string) =>
  `${workspaceId}:${kind}:${sourceId}`;

const isActive = (row: LinkRow) => row.removedAt === null;

const sameLink = (row: LinkRow, next: LinkRow) =>
  row.linkedBy === next.linkedBy &&
  row.confidence === next.confidence &&
  row.evidenceCode === next.evidenceCode &&
  sameTime(row.removedAt, next.removedAt);

/**
 * Writes Jev's answer for a source. `picks` null means Jev failed: links that exist stay, and a
 * source with none gets the fallback. An empty answer also gets the fallback. Links Jev or the
 * fallback made before that the answer no longer holds are dropped; member links and removals
 * stay. Returns whether any row changed.
 */
export const writeJevLinks = Effect.fn("LinkWriter.writeJevLinks")(function* (
  tx: DbTx,
  scope: WriteScope,
  kind: string,
  sourceId: string,
  picks: readonly LinkPick[] | null,
  fallback: LinkFallback | null,
) {
  const { workspaceId } = scope;

  yield* advisoryLock(tx, sourceLock(workspaceId, kind, sourceId));

  const existing = yield* lockSourceLinks(tx, workspaceId, kind, sourceId);
  const byControl = new Map(existing.map((row) => [row.scfControlId, row]));

  // A member's word, a link or a removal, is never overwritten.
  const held = (scfControlId: string) => {
    const row = byControl.get(scfControlId);

    return row !== undefined && (row.linkedBy === "member" || !isActive(row));
  };

  const wanted = new Map<string, LinkRow>();

  for (const pick of picks ?? []) {
    if (held(pick.scfControlId)) continue;

    wanted.set(pick.scfControlId, {
      scfControlId: pick.scfControlId,
      linkedBy: "jev",
      confidence: pick.confidence,
      evidenceCode: pick.evidenceCode,
      removedAt: null,
    });
  }

  const memberLinks = existing.filter((row) => row.linkedBy === "member" && isActive(row));

  const machineLinks = existing.filter(
    (row) => row.linkedBy !== "member" && isActive(row) && !wanted.has(row.scfControlId),
  );

  if (picks === null && machineLinks.length > 0) {
    // Jev failed on a source it linked before: keep its answer.
    return false;
  }

  // With no link left, the fallback comes back even where a member removed it: an open
  // finding always counts against a real control (spec 9.1.6).
  if (wanted.size === 0 && memberLinks.length === 0 && fallback) {
    wanted.set(fallback.scfControlId, {
      scfControlId: fallback.scfControlId,
      linkedBy: "rule",
      confidence: null,
      evidenceCode: fallback.evidenceCode,
      removedAt: null,
    });
  }

  const stale = machineLinks
    .filter((row) => !wanted.has(row.scfControlId))
    .map((row) => row.scfControlId);

  yield* dropSourceLinks(tx, workspaceId, kind, sourceId, stale);

  let changed = stale.length > 0;

  for (const next of wanted.values()) {
    const row = byControl.get(next.scfControlId);

    if (row && sameLink(row, next)) continue;

    yield* writeSourceLink(tx, { ...next, workspaceId, sourceKind: kind, sourceId });
    changed = true;
  }

  return changed;
});

/** A member's link: the control, and the ERL item; undefined keeps the item a link has. */
export interface MemberLink {
  readonly scfControlId: string;
  readonly evidenceCode?: string | null | undefined;
}

/**
 * A member's edit of a source's links (`Controls.updateLinks`): `links` replaces the active
 * links. A control left out keeps its row with `removed_at`; a control named becomes a member
 * link, which wins over Jev's. An edit that leaves a source with a fallback no link gets the
 * fallback (`linked_by = rule`), so removing every link never takes a finding off every control
 * (spec 9.1.6). Returns whether any row changed.
 */
export const writeMemberLinks = Effect.fn("LinkWriter.writeMemberLinks")(function* (
  tx: DbTx,
  scope: WriteScope,
  kind: string,
  sourceId: string,
  links: readonly MemberLink[],
  fallback: LinkFallback | null,
) {
  const { workspaceId, now } = scope;

  yield* advisoryLock(tx, sourceLock(workspaceId, kind, sourceId));

  const existing = yield* lockSourceLinks(tx, workspaceId, kind, sourceId);
  const byControl = new Map(existing.map((row) => [row.scfControlId, row]));
  const named = new Map(links.map((link) => [link.scfControlId, link]));
  const writes: LinkRow[] = [];

  for (const link of named.values()) {
    const row = byControl.get(link.scfControlId);

    const next: LinkRow = {
      scfControlId: link.scfControlId,
      linkedBy: "member",
      confidence: null,
      evidenceCode:
        link.evidenceCode === undefined ? (row?.evidenceCode ?? null) : link.evidenceCode,
      removedAt: null,
    };

    if (!row || !sameLink(row, next)) writes.push(next);
  }

  const kept = named.size === 0 ? fallback : null;

  for (const row of existing) {
    if (named.has(row.scfControlId) || !isActive(row)) continue;

    if (kept && row.scfControlId === kept.scfControlId) continue;

    writes.push({ ...row, removedAt: now });
  }

  if (kept) {
    const row = byControl.get(kept.scfControlId);

    const next: LinkRow = {
      scfControlId: kept.scfControlId,
      linkedBy: "rule",
      confidence: null,
      evidenceCode: kept.evidenceCode,
      removedAt: null,
    };

    if (!row || !sameLink(row, next)) writes.push(next);
  }

  for (const next of writes) {
    yield* writeSourceLink(tx, { ...next, workspaceId, sourceKind: kind, sourceId });
  }

  return writes.length > 0;
});

/** The active links of a source, in control order, without locking them. */
export const activeLinks = (tx: DbTx, workspaceId: string, kind: string, sourceId: string) =>
  storeCall("hub.activeLinks", async (): Promise<LinkRow[]> => {
    const rows = await tx.orm.public.SourceControlLink.where({
      workspaceId,
      sourceKind: kind,
      sourceId,
    })
      .where((row) => row.removedAt.isNull())
      .select("scfControlId", "linkedBy", "confidence", "evidenceCode", "removedAt")
      .orderBy((row) => row.scfControlId.asc())
      .all();

    return rows.map((row) => ({
      scfControlId: row.scfControlId,
      linkedBy: row.linkedBy,
      confidence: row.confidence,
      evidenceCode: row.evidenceCode,
      removedAt: row.removedAt,
    }));
  });

/** A draft with its control, and how the control was linked (null: the adapter's rule). */
export interface LinkedDraft {
  readonly draft: SignalDraft & { readonly scfControlId: string };
  readonly linkedBy: string | null;
  readonly confidence: number | null;
}

/**
 * The signal drafts of a Jev source, one per active link (spec 8.10): `SignalWriter` copies the
 * link's `linked_by` and confidence, and the link's evidence item becomes the draft's, unless the
 * draft names its own. Drafts of rule and source adapters keep their control.
 */
export const linkedDrafts = Effect.fnUntraced(function* (
  tx: DbTx,
  workspaceId: string,
  kind: string,
  sourceId: string,
  links: AdapterLinks<never>,
  drafts: readonly SignalDraft[],
) {
  const named = drafts.flatMap((draft): LinkedDraft[] =>
    draft.scfControlId === undefined
      ? []
      : [
          {
            draft: { ...draft, scfControlId: draft.scfControlId },
            linkedBy: null,
            confidence: null,
          },
        ],
  );

  const open = drafts.filter((draft) => draft.scfControlId === undefined);

  if (links.by !== "jev" || open.length === 0) return named;

  const rows = yield* activeLinks(tx, workspaceId, kind, sourceId);

  return [
    ...named,
    ...open.flatMap((draft) =>
      rows.map(
        (link): LinkedDraft => ({
          draft: {
            ...draft,
            scfControlId: link.scfControlId,
            evidenceCodes:
              draft.evidenceCodes && draft.evidenceCodes.length > 0
                ? draft.evidenceCodes
                : link.evidenceCode
                  ? [link.evidenceCode]
                  : [],
          },
          linkedBy: link.linkedBy,
          confidence: link.confidence,
        }),
      ),
    ),
  ];
});
