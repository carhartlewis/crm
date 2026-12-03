import {
  type Employment,
  isOneOf,
  PERSON_STATUSES,
  type PersonCheckKind,
  type PersonCheckStatus,
  type PersonStatus,
} from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceWrite,
  invalid,
  notFound,
  optionalText,
  parseTime,
  requiredText,
  requireId,
  requireManager,
  type WriteCtx,
  txidOf,
} from "./compliance/context.ts";
import { decodeComplianceFile, fileKey } from "./compliance/files.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";

/**
 * People and their checks (spec 4.5, 9.5, 12). Any member adds and edits people and records
 * checks; owners and admins archive. A person is found by email, which is stored lower case. A
 * check is one row per person, kind and subject: recording it again updates it.
 */

export interface CreatePersonInput {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly title?: string | null | undefined;
  readonly department?: string | null | undefined;
  readonly manager_person_id?: string | null | undefined;
  readonly employment?: Employment | undefined;
  readonly status?: PersonStatus | undefined;
  readonly started_at?: string | null | undefined;
}

export interface UpdatePersonInput {
  readonly name?: string | undefined;
  readonly email?: string | undefined;
  readonly title?: string | null | undefined;
  readonly department?: string | null | undefined;
  readonly manager_person_id?: string | null | undefined;
  readonly employment?: Employment | undefined;
  readonly status?: PersonStatus | undefined;
  readonly started_at?: string | null | undefined;
  readonly left_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

export interface RecordCheckInput {
  readonly id: string;
  readonly kind: PersonCheckKind;
  readonly subject_id?: string | null | undefined;
  readonly status: PersonCheckStatus;
  readonly decided_at?: string | null | undefined;
  readonly valid_until?: string | null | undefined;
  readonly file?: { readonly filename: string; readonly data: string } | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface PeopleService {
  readonly create: (actor: Actor, input: CreatePersonInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdatePersonInput) => Written;
  readonly recordCheck: (actor: Actor, personId: string, input: RecordCheckInput) => Written;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A person's email, lower case, or a refusal. */
export function personEmail(value: string) {
  const email = value.trim().toLowerCase();

  if (!EMAIL.test(email) || email.length > 320) throw invalid("Enter a valid email address.");

  return email;
}

/** The manager must be another person of the workspace. */
async function manager(tx: DbTx, workspaceId: string, personId: string, managerId: string | null) {
  if (managerId === null) return null;

  if (managerId === personId) throw invalid("A person cannot manage themselves.");

  const row = await tx.orm.public.Person.where({ workspaceId, id: managerId }).first();

  if (!row) throw notFound("manager");

  return managerId;
}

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

export function makePeople(deps: ComplianceDeps): PeopleService {
  const write = complianceWrite(deps);

  return {
    create: (actor, input) =>
      write(actor, "add person", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.person, input.id, "person");
        const known = await tx.orm.public.Person.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId) throw invalid("That person id is taken.");

          return;
        }

        const email = personEmail(input.email);

        if (await tx.orm.public.Person.where({ workspaceId, email }).first()) {
          throw invalid("A person with this email is in the workspace already.");
        }

        // A member with this email is this person.
        const user = await tx.orm.public.User.where({ email }).first();

        const member = user
          ? await tx.orm.public.Member.where({
              organizationId: workspaceId,
              userId: user.id,
            }).first()
          : null;

        await tx.orm.public.Person.create({
          id,
          workspaceId,
          userId: member ? member.userId : null,
          name: requiredText(input.name, "The name", 200),
          email,
          title: optionalText(input.title, "The title", 200) ?? null,
          department: optionalText(input.department, "The department", 200) ?? null,
          managerPersonId: await manager(tx, workspaceId, id, input.manager_person_id ?? null),
          employment: input.employment ?? "employee",
          status: input.status ?? "active",
          startedAt: parseTime(input.started_at, "The start date") ?? null,
          source: "manual",
        });

        await event({ type: "person.added", subjectId: id, payload: { source: "manual" } });
      }).pipe(Effect.map(txidOf)),

    update: (actor, id, input) =>
      write(actor, "update person", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;
        const person = await tx.orm.public.Person.where({ workspaceId, id }).first();

        if (!person) throw notFound("person");

        if (input.archived !== undefined) requireManager(caller, "archive people");

        const email = input.email === undefined ? person.email : personEmail(input.email);

        if (
          email !== person.email &&
          (await tx.orm.public.Person.where({ workspaceId, email }).first())
        ) {
          throw invalid("A person with this email is in the workspace already.");
        }

        const status = input.status ?? person.status;

        const leftAt =
          input.left_at !== undefined
            ? (parseTime(input.left_at, "The leaving date") ?? null)
            : status === "left"
              ? (person.leftAt ?? now)
              : person.leftAt;

        await tx.orm.public.Person.where({ id }).update({
          name: input.name === undefined ? person.name : requiredText(input.name, "The name", 200),
          email,
          title:
            input.title === undefined
              ? person.title
              : (optionalText(input.title, "The title", 200) ?? null),
          department:
            input.department === undefined
              ? person.department
              : (optionalText(input.department, "The department", 200) ?? null),
          managerPersonId:
            input.manager_person_id === undefined
              ? person.managerPersonId
              : await manager(tx, workspaceId, id, input.manager_person_id),
          employment: input.employment ?? person.employment,
          status,
          startedAt:
            input.started_at === undefined
              ? person.startedAt
              : (parseTime(input.started_at, "The start date") ?? null),
          leftAt,
          archivedAt:
            input.archived === undefined
              ? person.archivedAt
              : input.archived
                ? (person.archivedAt ?? now)
                : null,
          updatedAt: now,
        });

        await event({
          type: "person.updated",
          subjectId: id,
          payload: { status: isOneOf(PERSON_STATUSES, status) ? status : "active" },
        });
      }).pipe(Effect.map(txidOf)),

    recordCheck: (actor, personId, input) => {
      const file = input.file ? decodeComplianceFile(input.file) : null;

      return write(actor, "record person check", async (ctx) => {
        const { tx, caller, now } = ctx;
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.person_check, input.id, "check");

        if (file && !file.ok) throw invalid(file.message);

        const person = await tx.orm.public.Person.where({ workspaceId, id: personId }).first();

        if (!person) throw notFound("person");

        const key = file?.ok ? fileKey(workspaceId, "person-checks", id) : null;

        if (key && file?.ok) await deps.files.put(key, file.file);

        await upsertCheck(ctx, {
          id,
          personId,
          kind: input.kind,
          subjectId: optionalText(input.subject_id, "The subject", 200) ?? null,
          status: input.status,
          decidedAt: parseTime(input.decided_at, "The decision date") ?? now,
          validUntil: parseTime(input.valid_until, "The expiry") ?? null,
          fileKey: key,
        });
      }).pipe(Effect.map(txidOf));
    },
  };
}

export class People extends Context.Service<People, PeopleService>()("@comp/api/services/People") {
  static readonly layer = Layer.effect(
    People,
    Effect.gen(function* () {
      return makePeople(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
