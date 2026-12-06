import type { DbTx } from "../../platform/txid.ts";

/** The device rows a check-in, an enrolment and a removal read and write (spec 9.6). */

const TEXT = "pg/text@1";

export type DeviceRow = NonNullable<Awaited<ReturnType<typeof deviceRow>>>;

export const deviceRow = (tx: DbTx, where: { workspaceId?: string; id: string }) =>
  tx.orm.public.Device.where(where).first();

/**
 * Whether a device's person may still use it: a person who has not left and is still a member.
 * A device is enrolled by its person's member account, so a person without one (its user was
 * deleted, which clears `person.user_id`) has no device that works.
 */
export async function personActive(tx: DbTx, workspaceId: string, personId: string) {
  const person = await tx.orm.public.Person.where({ workspaceId, id: personId }).first();

  if (!person || person.archivedAt !== null || person.status === "left") return null;

  if (person.userId === null) return null;

  const member = await tx.orm.public.Member.where({
    organizationId: workspaceId,
    userId: person.userId,
  }).first();

  return member ? person : null;
}

export async function workspaceName(tx: DbTx, workspaceId: string) {
  return (await tx.orm.public.Workspace.where({ id: workspaceId }).first())?.name ?? "";
}

/**
 * Writes the person's `device` check for one device (person_check kind `device`, subject the
 * device): passed while the device passes, failed while a check fails, else pending, and
 * `expired` once the device is removed; the row stays. Returns its id and whether its status
 * changed, which the caller records as `person_check.decided`.
 */
export async function writePersonCheck(
  tx: DbTx,
  row: { id: string; workspaceId: string; personId: string },
  status: "pending" | "passed" | "failed" | "expired",
  now: Date,
  newId: () => string,
) {
  const before = await tx.orm.public.PersonCheck.where({
    personId: row.personId,
    kind: "device",
    subjectId: row.id,
  })
    .select("status")
    .first();

  const record = JSON.stringify({
    id: newId(),
    workspace_id: row.workspaceId,
    person_id: row.personId,
    subject_id: row.id,
    status,
    decided_at: now.toISOString(),
  });

  const rows = await tx.query(
    tx.raw.sql`INSERT INTO person_check (id, workspace_id, person_id, kind, subject_id, status,
        decided_at, created_at, updated_at)
      SELECT r.id, r.workspace_id, r.person_id, 'device', r.subject_id, r.status, r.decided_at,
             now(), now()
        FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, person_id text,
             subject_id text, status text, decided_at timestamptz)
      ON CONFLICT (person_id, kind, coalesce(subject_id, '')) DO UPDATE SET
        status = EXCLUDED.status, decided_at = EXCLUDED.decided_at, updated_at = now()
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  const id = [...rows][0]?.id;

  if (id === undefined) throw new Error("The device's person check was not written.");

  return { id, changed: before?.status !== status };
}
