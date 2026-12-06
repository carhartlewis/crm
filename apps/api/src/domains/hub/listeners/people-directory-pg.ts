import { createId, ID_PREFIXES } from "@comp/core/ids";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";

/** What `people-directory` reads and writes. */

const TEXT = "pg/text@1";

/**
 * Links or adds the person of one member, found by email (`source = member`); the new person's
 * id, or null when the member is gone or the person existed already.
 */
export const personOfMember = (tx: DbTx, workspaceId: string, userId: string) =>
  storeCall("hub.people.personOfMember", async () => {
    const member = await tx.orm.public.Member.where({
      organizationId: workspaceId,
      userId,
    }).first();

    const user = member ? await tx.orm.public.User.where({ id: userId }).first() : null;

    if (!member || !user) return null;

    const email = user.email.trim().toLowerCase();

    const record = JSON.stringify({
      id: createId(ID_PREFIXES.person),
      workspace_id: workspaceId,
      user_id: userId,
      name: user.name.trim() || email,
      email,
      started_at: member.createdAt.toISOString(),
    });

    const inserted = await tx.query(
      tx.raw.sql`INSERT INTO person (id, workspace_id, user_id, name, email, employment, status,
          started_at, source, created_at, updated_at)
        SELECT r.id, r.workspace_id, r.user_id, r.name, r.email, 'employee', 'active',
               r.started_at, 'member', now(), now()
          FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, user_id text,
               name text, email text, started_at timestamptz)
        ON CONFLICT (workspace_id, email) DO UPDATE SET user_id = EXCLUDED.user_id,
          updated_at = now()
          WHERE person.user_id IS NULL
        RETURNING id, (xmax = 0)::text AS fresh`
        .returnsRow({ id: TEXT, fresh: TEXT })
        .build(),
    );

    const row = [...inserted][0];

    return row && row.fresh === "true" ? row.id : null;
  });

/** The users of a workspace's members. */
export const memberUsers = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.people.memberUsers", async () => {
    const members = await tx.orm.public.Member.where({ organizationId: workspaceId })
      .select("userId")
      .all();

    return members.map((member) => member.userId);
  });
