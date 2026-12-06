import { isOneOf, PERSON_STATUSES } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { PERSON_FIELDS } from "@comp/core/records";
import {
  fieldValue,
  invalid,
  notFound,
  optionalText,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
} from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite } from "../compliance/context-pg.ts";
import { decodeComplianceFile, fileKey } from "../compliance/files.ts";
import type { DbTx } from "../../platform/txid.ts";
import { personEmail } from "./people.ts";
import type { PeopleStoreService } from "./people-store.ts";
import { upsertCheck } from "./person-checks-pg.ts";

/** The Postgres adapter of `PeopleStore`: each call is one compliance transaction. */

/** The manager must be another person of the workspace. */
async function manager(tx: DbTx, workspaceId: string, personId: string, managerId: string | null) {
  if (managerId === null) return null;

  if (managerId === personId) throw invalid("A person cannot manage themselves.");

  const row = await tx.orm.public.Person.where({ workspaceId, id: managerId }).first();

  if (!row) throw notFound("manager");

  return managerId;
}

export function pgPeopleStore(deps: ComplianceDeps): PeopleStoreService {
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
          name: requiredValue(PERSON_FIELDS.name, input.name),
          email,
          title: fieldValue(PERSON_FIELDS.title, input.title) ?? null,
          department: fieldValue(PERSON_FIELDS.department, input.department) ?? null,
          managerPersonId: await manager(tx, workspaceId, id, input.manager_person_id ?? null),
          employment: input.employment ?? "employee",
          status: input.status ?? "active",
          startedAt: parseTime(input.started_at, "The start date") ?? null,
          source: "manual",
        });

        await event({ type: "person.added", subjectId: id, payload: { source: "manual" } });
      }),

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
            : status === "left" || status === "leaving"
              ? (person.leftAt ?? now)
              : person.leftAt;

        await tx.orm.public.Person.where({ id }).update({
          name:
            input.name === undefined ? person.name : requiredValue(PERSON_FIELDS.name, input.name),
          email,
          title:
            input.title === undefined
              ? person.title
              : (fieldValue(PERSON_FIELDS.title, input.title) ?? null),
          department:
            input.department === undefined
              ? person.department
              : (fieldValue(PERSON_FIELDS.department, input.department) ?? null),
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
      }),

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
      });
    },
  };
}
