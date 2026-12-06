import type { PersonCheckKind, PersonCheckStatus } from "@comp/core/compliance";
import type { WriteCtx } from "../compliance/context-pg.ts";

const TEXT = "pg/text@1";

/**
 * Records a check on one person (9.5): one row per person, kind and subject, so recording it
 * again updates it. Emits `person_check.decided`. `Policies.acknowledge` writes through it too.
 */
export async function upsertCheck(
  ctx: Pick<WriteCtx, "tx" | "caller" | "now" | "event">,
  input: {
    readonly id: string;
    readonly personId: string;
    readonly kind: PersonCheckKind;
    readonly subjectId: string | null;
    readonly status: PersonCheckStatus;
    readonly decidedAt: Date;
    readonly validUntil: Date | null;
    readonly fileKey: string | null;
  },
) {
  const { tx, caller } = ctx;

  const record = JSON.stringify({
    id: input.id,
    workspace_id: caller.workspaceId,
    person_id: input.personId,
    kind: input.kind,
    subject_id: input.subjectId,
    status: input.status,
    decided_at: input.decidedAt.toISOString(),
    valid_until: input.validUntil?.toISOString() ?? null,
    decided_by_id: caller.userId,
    file_key: input.fileKey,
  });

  const rows = await tx.query(
    tx.raw.sql`INSERT INTO person_check (id, workspace_id, person_id, kind, subject_id, status,
        decided_at, valid_until, decided_by_id, file_key, created_at, updated_at)
      SELECT r.id, r.workspace_id, r.person_id, r.kind, r.subject_id, r.status, r.decided_at,
             r.valid_until, r.decided_by_id, r.file_key, now(), now()
        FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, person_id text,
             kind text, subject_id text, status text, decided_at timestamptz,
             valid_until timestamptz, decided_by_id text, file_key text)
      ON CONFLICT (person_id, kind, coalesce(subject_id, '')) DO UPDATE SET
        status = EXCLUDED.status, decided_at = EXCLUDED.decided_at,
        valid_until = EXCLUDED.valid_until, decided_by_id = EXCLUDED.decided_by_id,
        file_key = coalesce(EXCLUDED.file_key, person_check.file_key), updated_at = now()
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  const id = [...rows][0]?.id ?? input.id;

  await ctx.event({
    type: "person_check.decided",
    subjectId: id,
    payload: { kind: input.kind, status: input.status },
  });

  return id;
}
