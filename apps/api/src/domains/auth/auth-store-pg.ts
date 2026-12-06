/** The Postgres adapter of `AuthStore` (ADR 0062). */
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { setMailConnection } from "../mail/mail-connection-pg.ts";
import type { AuthStoreService } from "./auth-store.ts";

export function pgAuthStore(pool: Pool): AuthStoreService {
  return {
    saveMailbox: (grant) =>
      storeCall("auth.saveMailbox", async () => {
        await pool.query(
          `INSERT INTO mailbox (id,account_id,user_id,address,google_sub,granted_scopes,status)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (account_id) DO UPDATE SET address=EXCLUDED.address,
           granted_scopes=EXCLUDED.granted_scopes, updated_at=now(), last_error=NULL,
           status=CASE WHEN mailbox.status IN ('paused','disconnected') THEN mailbox.status ELSE EXCLUDED.status END`,
          [
            createId(ID_PREFIXES.mailbox),
            grant.accountId,
            grant.userId,
            grant.address,
            grant.googleSub,
            grant.grantedScopes,
            grant.hasRefreshToken ? "active" : "needs_reconnect",
          ],
        );
      }),
    pauseSignins: (workspaceId, userId) =>
      storeCall("auth.pauseSignins", async () => {
        await pool.query(
          `UPDATE browser_signin SET status = 'paused', updated_at = now()
           WHERE workspace_id = $1 AND owner_user_id = $2`,
          [workspaceId, userId],
        );
      }),
    isMember: (workspaceId, userId) =>
      storeCall("auth.isMember", async () =>
        Boolean(
          (
            await pool.query(
              'SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
              [workspaceId, userId],
            )
          ).rowCount,
        ),
      ),
    setMailConnection: (userId, connect) =>
      storeCall("auth.setMailConnection", () => setMailConnection(pool, userId, connect)),
  };
}
