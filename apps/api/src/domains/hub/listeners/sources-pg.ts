import type { HubEvent } from "@comp/core/events";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { sourcesOfEvent } from "../../vendors/vendor-findings-sources-pg.ts";

/**
 * Every source an event changes for one adapter (`sourcesOfEvent`): the ids it names, plus the
 * sources its `related` lookup finds in current rows.
 */
export const eventSources = (
  tx: DbTx,
  workspaceId: string,
  adapter: Parameters<typeof sourcesOfEvent>[2],
  event: HubEvent,
) => storeCall("hub.eventSources", () => sourcesOfEvent(tx, workspaceId, adapter, event));
