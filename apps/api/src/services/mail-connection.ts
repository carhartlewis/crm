import type { Pool } from "pg";

/** Google sign-in owns the account identity. Disconnect removes the stored tokens and
 * disables mailbox work across the member's workspaces, preserving logged conversations. */
export async function setMailConnection(db: Pick<Pool, "query">, userId: string, connect: boolean) {
  if (connect) {
    await db.query(
      "UPDATE mailbox SET status='needs_reconnect',granted_scopes='{}',updated_at=now() WHERE user_id=$1 AND status='disconnected'",
      [userId],
    );

    return;
  }

  await db.query(
    `WITH disabled AS (
    UPDATE mailbox SET status='disconnected',granted_scopes='{}',last_error=NULL,updated_at=now()
    WHERE user_id=$1 RETURNING account_id
  ) UPDATE account SET "accessToken"=NULL,"refreshToken"=NULL,"accessTokenExpiresAt"=NULL,
    "refreshTokenExpiresAt"=NULL,"updatedAt"=now()
    WHERE "userId"=$1 AND "providerId"='google' AND id IN (SELECT account_id FROM disabled)`,
    [userId],
  );
}
