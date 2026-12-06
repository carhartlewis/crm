/** The Postgres adapter of `TrackingStore`, with rate counts in Redis (ADR 0062). */
import type { Db } from "@comp/core/db";
import type { BatchKv } from "@comp/core/kv";
import { MAX_ROLLUP_VISITS } from "@comp/core/tracking";
import { storeCall } from "../../platform/failures.ts";
import { transactWithTxid } from "../../platform/txid.ts";
import type { TrackingStoreService } from "./tracking-store.ts";

/** The match columns an identify call sets; one left out keeps its old value. */
interface VisitMatchPatch {
  contactId?: string;
  companyId?: string;
}

export function prismaTrackingStore(db: Db, kv: BatchKv): TrackingStoreService {
  const orm = db.orm.public;

  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "tracking.isMember",
        async () =>
          (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
      ),
    trackingKey: (workspaceId) =>
      storeCall(
        "tracking.trackingKey",
        async () =>
          (await orm.WorkspaceSetting.where({ workspaceId }).first())?.trackingKey ?? null,
      ),
    setTrackingKey: (workspaceId, key) =>
      storeCall("tracking.setTrackingKey", async () => {
        const { result, txid } = await transactWithTxid(db, async (tx) => {
          const [row] = await tx.query(
            tx.raw.sql`
            INSERT INTO workspace_setting (workspace_id, tracking_key, updated_at)
            VALUES (${workspaceId}, NULLIF(${key ?? ""}::text, ''), now())
            ON CONFLICT (workspace_id) DO UPDATE SET tracking_key =
              CASE WHEN EXCLUDED.tracking_key IS NULL THEN NULL
                   ELSE COALESCE(workspace_setting.tracking_key, EXCLUDED.tracking_key) END,
              updated_at = clock_timestamp()
            RETURNING COALESCE(tracking_key, '') AS key`
              .returnsRow({ key: "pg/text@1" })
              .build(),
          );

          if (!row) throw new Error("Tracking settings were not saved");

          return row.key || null;
        });

        return { key: result, txid };
      }),
    workspaceForKey: (key) =>
      storeCall(
        "tracking.workspaceForKey",
        async () =>
          (await orm.WorkspaceSetting.where({ trackingKey: key }).first())?.workspaceId ?? null,
      ),
    recordExists: (table, workspaceId, id) =>
      storeCall("tracking.recordExists", async () =>
        table === "company"
          ? (await orm.Company.where({ id, workspaceId }).first()) !== null
          : (await orm.Contact.where({ id, workspaceId }).first()) !== null,
      ),
    contactByEmail: (workspaceId, email) =>
      storeCall("tracking.contactByEmail", async () => {
        const rows = await orm.Contact.where({ workspaceId, email })
          .select("id", "companyId", "archivedAt")
          .limit(10)
          .all();

        const contact = rows.find((row) => row.archivedAt === null) ?? rows[0];

        return contact ? { id: contact.id, companyId: contact.companyId } : null;
      }),
    companyByDomain: (workspaceId, domain) =>
      storeCall(
        "tracking.companyByDomain",
        async () =>
          (await orm.Company.where({ workspaceId, domain }).select("id").first())?.id ?? null,
      ),
    visitorMatch: (workspaceId, visitorId) =>
      storeCall("tracking.visitorMatch", async () => {
        // Identifying matches every visit of a visitor, so the latest one carries the match.
        const row = await orm.WebsiteVisit.where({ workspaceId, visitorId })
          .orderBy((visit) => visit.occurredAt.desc())
          .select("contactId", "companyId")
          .first();

        return row && (row.contactId || row.companyId)
          ? { contactId: row.contactId, companyId: row.companyId }
          : null;
      }),
    matchVisitor: (workspaceId, visitorId, match) =>
      storeCall("tracking.matchVisitor", async () => {
        const patch: VisitMatchPatch = {};

        if (match.contactId) patch.contactId = match.contactId;

        if (match.companyId) patch.companyId = match.companyId;

        if (patch.contactId || patch.companyId) {
          await orm.WebsiteVisit.where({ workspaceId, visitorId }).updateAll(patch);
        }
      }),
    insertVisit: (visit) =>
      storeCall("tracking.insertVisit", async () => {
        await orm.WebsiteVisit.create({ ...visit });
      }),
    visits: (workspaceId, target) =>
      storeCall("tracking.visits", () =>
        orm.WebsiteVisit.where({ workspaceId, ...target })
          .orderBy((visit) => visit.occurredAt.desc())
          .select("path", "referrer", "utmSource", "utmMedium", "utmCampaign", "occurredAt")
          .limit(MAX_ROLLUP_VISITS)
          .all(),
      ),
    countCall: (counter, windowSeconds) =>
      storeCall("tracking.countCall", () => kv.increment(counter, windowSeconds)),
  };
}
