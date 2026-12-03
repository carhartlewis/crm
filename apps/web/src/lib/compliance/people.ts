import { PEOPLE_SYNC_PATH, PERSON_CHECKS_SYNC_PATH } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { readOnly } from "../read-only-collection.ts";
import { syncedRecords } from "../synced-records.ts";
import type { Person, PersonCheck } from "./rows.ts";
import { archivedFlag, fileBody, patchOf, writeAndAwait } from "./write.ts";

const EDITABLE = [
  "name",
  "email",
  "title",
  "department",
  "manager_person_id",
  "employment",
  "status",
  "started_at",
  "left_at",
] as const;

export const peopleCollection = syncedRecords<Person>({
  name: "people",
  syncPath: PEOPLE_SYNC_PATH,
  writePath: "/api/people",
  createBody: (row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    title: row.title,
    department: row.department,
    manager_person_id: row.manager_person_id,
    employment: row.employment,
    status: row.status,
    started_at: row.started_at,
  }),
  patchBody: (changes) => ({ ...patchOf(changes, EDITABLE), ...archivedFlag(changes) }),
});

export type PeopleCollection = ReturnType<typeof peopleCollection>;

export const personChecksCollection = readOnly<PersonCheck>(
  "person-checks",
  PERSON_CHECKS_SYNC_PATH,
);

/** A check counts while it passed or is exempt and has not lapsed (spec 7.0). */
export function isCountingCheck(check: Pick<PersonCheck, "status" | "valid_until">, now: Date) {
  return (
    (check.status === "passed" || check.status === "exempt") &&
    (check.valid_until === null || new Date(check.valid_until) > now)
  );
}

/** "3 of 4": a person's counting checks of all their checks. */
export function checkCount(checks: readonly PersonCheck[], now: Date) {
  return { done: checks.filter((check) => isCountingCheck(check, now)).length, all: checks.length };
}

export interface PersonInput {
  readonly name: string;
  readonly email: string;
  readonly title: string | null;
  readonly department: string | null;
  readonly manager_person_id: string | null;
  readonly employment: string;
  readonly started_at: string | null;
}

export function newPerson(workspaceId: string, input: PersonInput): Person {
  const now = new Date().toISOString();

  return {
    id: createId(ID_PREFIXES.person),
    workspace_id: workspaceId,
    user_id: null,
    name: input.name,
    email: input.email.trim().toLowerCase(),
    title: input.title,
    department: input.department,
    manager_person_id: input.manager_person_id,
    employment: input.employment,
    status: "active",
    started_at: input.started_at,
    left_at: null,
    source: "manual",
    created_at: now,
    updated_at: now,
    archived_at: null,
  };
}

export const createPersonMutation = mutationOptions({
  mutationKey: ["people", "create"],
  mutationFn: async (args: {
    collection: PeopleCollection;
    workspaceId: string;
    input: PersonInput;
  }) => {
    const row = newPerson(args.workspaceId, args.input);

    await args.collection.insert(row).when("settled");

    return row.id;
  },
});

export interface CheckInput {
  readonly kind: string;
  readonly status: string;
  readonly subject_id: string | null;
  readonly decided_at: string | null;
  readonly valid_until: string | null;
  readonly file: File | null;
}

/** Records a check on a person; the check of the same kind and subject is updated instead. */
export const recordCheckMutation = mutationOptions({
  mutationKey: ["people", "record-check"],
  mutationFn: async (args: { workspaceId: string; personId: string; input: CheckInput }) => {
    const check = {
      id: createId(ID_PREFIXES.person_check),
      kind: args.input.kind,
      subject_id: args.input.subject_id,
      status: args.input.status,
      decided_at: args.input.decided_at,
      valid_until: args.input.valid_until,
    };

    const body = args.input.file ? { ...check, file: await fileBody(args.input.file) } : check;

    return writeAndAwait(
      personChecksCollection(args.workspaceId),
      `/api/people/${encodeURIComponent(args.personId)}/checks`,
      "POST",
      body,
    );
  },
});
