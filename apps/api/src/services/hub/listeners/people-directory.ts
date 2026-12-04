import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../txid.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `people-directory` (spec 8.4): a member who joins gets a person, found by email (`source =
 * member`). A person a member added by hand first is linked to the account instead. Emits
 * `person.added` for a new row only.
 */

const TEXT = "pg/text@1";

/** Links or adds the person of one member; true when it added one. */
async function personForMember(tx: DbTx, ctx: ListenerCtx, userId: string) {
  const { workspaceId } = ctx;

  const member = await tx.orm.public.Member.where({ organizationId: workspaceId, userId }).first();
  const user = member ? await tx.orm.public.User.where({ id: userId }).first() : null;

  if (!member || !user) return false;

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

  if (!row || row.fresh !== "true") return false;

  await ctx.emit({ type: "person.added", subjectId: row.id, payload: { source: "member" } });

  return true;
}

export const peopleDirectory: Listener = {
  id: "people-directory",
  version: 1,
  events: ["member.joined"],
  emits: ["person.added"],
  apply: (events, _prepared, ctx) =>
    step("people-directory", async () => {
      for (const userId of unique(events.map((event) => event.subjectId))) {
        // oxlint-disable-next-line no-await-in-loop -- one member after another.
        if (await personForMember(ctx.tx, ctx, userId)) ctx.tally("people");
      }
    }),
  reconcile: (workspaceId, ctx) =>
    step("people-directory", async () => {
      const members = await ctx.tx.orm.public.Member.where({ organizationId: workspaceId })
        .select("userId")
        .all();

      for (const member of members) {
        // oxlint-disable-next-line no-await-in-loop -- one member after another.
        await personForMember(ctx.tx, ctx, member.userId);
      }
    }),
};
