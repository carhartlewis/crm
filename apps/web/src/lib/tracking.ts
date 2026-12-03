import { COMPANY_VISITS_SYNC_PATH, CONTACT_VISITS_SYNC_PATH } from "@comp/core/api";
import { MAX_ROLLUP_VISITS, websiteRollup } from "@comp/core/tracking";
import { useLiveQuery } from "@tanstack/react-db";
import { mutationOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import { syncedWrite } from "./sync-collections.ts";
import { workspaceSettingsCollection } from "./money.ts";
import { readRecord } from "./read-only-collection.ts";

export type ActivityKind = "company" | "contact";

type Visit = {
  id: string;
  path: string;
  referrer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  occurred_at: string;
};

const visits = {
  company: readRecord<Visit>("company-visits", COMPANY_VISITS_SYNC_PATH, "record"),
  contact: readRecord<Visit>("contact-visits", CONTACT_VISITS_SYNC_PATH, "record"),
};

export function useWebsiteActivity(workspaceId: string, kind: ActivityKind, id: string) {
  const { data } = useLiveQuery({
    query: (q) =>
      q
        .from({ visit: visits[kind](workspaceId, id) })
        .orderBy(({ visit }) => visit.occurred_at, "desc")
        .limit(MAX_ROLLUP_VISITS),
  });

  return useMemo(
    () =>
      websiteRollup(
        (data ?? []).map((row) => ({
          path: row.path,
          referrer: row.referrer,
          utmSource: row.utm_source,
          utmMedium: row.utm_medium,
          utmCampaign: row.utm_campaign,
          occurredAt: new Date(row.occurred_at),
        })),
      ),
    [data],
  );
}

export const trackingMutation = (workspaceId: string, method: "POST" | "DELETE") =>
  mutationOptions({
    mutationFn: async () => {
      const { txid } = await syncedWrite("/api/tracking", method);
      await workspaceSettingsCollection(workspaceId).utils.awaitTxId(txid);
    },
  });
