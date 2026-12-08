import { storedPolicyFacts } from "@comp/compliance/policy-facts";
import { isTaskKindRef, itemsOfValue, type TaskItem } from "@comp/compliance/tasks";
import { isHubProducer, isOneOf, POLICY_FACTS } from "@comp/core/compliance";
import type { Actor } from "../../records/record-writes.ts";
import { notFound } from "../context.ts";
import { type ComplianceDeps, complianceRead } from "../context-pg.ts";

/** Task, people and policy reads for the agent's `comp__` tools (spec 11), times as ISO strings. */

const iso = (date: Date | null) => (date ? date.toISOString() : null);

type TaskRow = {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly priority: string;
  readonly assigneeUserId: string | null;
  readonly dueAt: Date | null;
  readonly producer: string;
  readonly closesWhen: string | null;
  readonly controlId: string | null;
  readonly personId: string | null;
  readonly policyId: string | null;
  readonly vendorId: string | null;
  readonly riskId: string | null;
  readonly evidenceId: string | null;
  readonly frameworkId: string | null;
  readonly requirementId: string | null;
  readonly items: unknown;
};

const isOpenTask = (row: { readonly status: string }) =>
  row.status === "open" || row.status === "in_progress";

/** A task as `list_tasks` returns it; `items` are a hub task's open records, by due date. */
interface TaskOut {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly priority: string;
  readonly assignee_user_id: string | null;
  readonly due_at: string | null;
  readonly producer: string;
  readonly closes_when: string | null;
  readonly control_id: string | null;
  readonly person_id: string | null;
  readonly policy_id: string | null;
  readonly vendor_id: string | null;
  readonly risk_id: string | null;
  readonly evidence_id: string | null;
  readonly framework_id: string | null;
  readonly requirement_id: string | null;
  readonly items: readonly TaskItem[];
}

function taskOut(row: TaskRow): TaskOut {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignee_user_id: row.assigneeUserId,
    due_at: iso(row.dueAt),
    producer: row.producer,
    closes_when: row.closesWhen,
    control_id: row.controlId,
    person_id: row.personId,
    policy_id: row.policyId,
    vendor_id: row.vendorId,
    risk_id: row.riskId,
    evidence_id: row.evidenceId,
    framework_id: row.frameworkId,
    requirement_id: row.requirementId,
    items: itemsOfValue(row.items),
  };
}

export function recordReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    tasks: (
      actor: Actor,
      filter: {
        readonly status?: string | undefined;
        readonly assignee?: string | undefined;
        readonly limit?: number | undefined;
      },
    ) =>
      read(actor, "list tasks", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Task.where({ workspaceId: caller.workspaceId })
          .where((row) => row.archivedAt.isNull())
          .orderBy((row) => row.createdAt.desc())
          .all();

        // A hub task is one per kind of work with its open records as `items` (ADR 0059); the
        // per-record tasks from before it are left out.
        return {
          tasks: rows
            .filter((row) => !isHubProducer(row.producer) || isTaskKindRef(row.subjectRef))
            .filter(
              (row) =>
                (filter.status ? row.status === filter.status : isOpenTask(row)) &&
                (!filter.assignee ||
                  row.assigneeUserId === filter.assignee ||
                  itemsOfValue(row.items).some(
                    (item) => item.assignee_user_id === filter.assignee,
                  )),
            )
            .slice(0, filter.limit ?? 100)
            .map(taskOut),
        };
      }),

    people: (
      actor: Actor,
      filter: {
        readonly id?: string | undefined;
        readonly status?: string | undefined;
        readonly limit?: number | undefined;
      },
    ) =>
      read(actor, "list people", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Person.where({ workspaceId: caller.workspaceId })
          .where((row) => row.archivedAt.isNull())
          .orderBy((row) => row.name.asc())
          .all();

        const checks = await tx.orm.public.PersonCheck.where({ workspaceId: caller.workspaceId })
          .select("personId", "kind", "status", "validUntil")
          .all();

        return {
          people: rows
            .filter((row) => !filter.id || row.id === filter.id)
            .filter((row) => !filter.status || row.status === filter.status)
            .slice(0, filter.limit ?? 200)
            .map((row) => ({
              id: row.id,
              name: row.name,
              email: row.email,
              title: row.title,
              department: row.department,
              status: row.status,
              employment: row.employment,
              user_id: row.userId,
              manager_person_id: row.managerPersonId,
              started_at: iso(row.startedAt),
              left_at: iso(row.leftAt),
              checks: checks
                .filter((check) => check.personId === row.id)
                .map((check) => ({
                  kind: check.kind,
                  status: check.status,
                  valid_until: iso(check.validUntil),
                })),
            })),
        };
      }),

    policies: (actor: Actor) =>
      read(actor, "list policies", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Policy.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.name.asc())
          .all();

        return {
          policies: rows.map((row) => ({
            id: row.id,
            name: row.name,
            status: row.status,
            owner_user_id: row.ownerUserId,
            approver_user_id: row.approverUserId,
            review_frequency: row.reviewFrequency,
            next_review_at: iso(row.nextReviewAt),
            published_version_id: row.publishedVersionId,
          })),
        };
      }),

    policy: (actor: Actor, id: string) =>
      read(actor, "read policy", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const policy = await tx.orm.public.Policy.where({ workspaceId, id }).first();

        if (!policy) throw notFound("policy");

        const versions = await tx.orm.public.PolicyVersion.where({ workspaceId, policyId: id })
          .select("id", "revision", "status", "source", "driftFact", "publishedAt", "body")
          .orderBy((row) => row.revision.desc())
          .all();

        const published = versions.find((version) => version.id === policy.publishedVersionId);

        const latest =
          versions.find((version) => ["draft", "approved", "published"].includes(version.status)) ??
          versions[0];

        const copy = await tx.orm.public.PolicyWorkingCopy.where({
          policyId: id,
          base: latest?.id ?? "new",
        }).first();

        const links = await tx.orm.public.PolicyControl.where({ workspaceId, policyId: id }).all();

        const controls =
          links.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.id.in(links.map((link) => link.controlId)))
                .select("id", "scfId")
                .all();

        // A person knows an evidence item by its name, not its code: the agent names it so.
        const codes = links.flatMap((link) => (link.evidenceCode ? [link.evidenceCode] : []));

        const evidence =
          codes.length === 0
            ? []
            : await tx.orm.public.Evidence.where({ workspaceId })
                .where((row) => row.code.in(codes))
                .select("code", "name")
                .all();

        return {
          id: policy.id,
          name: policy.name,
          description: policy.description,
          status: policy.status,
          owner_user_id: policy.ownerUserId,
          approver_user_id: policy.approverUserId,
          review_frequency: policy.reviewFrequency,
          next_review_at: iso(policy.nextReviewAt),
          facts: storedPolicyFacts(policy.facts),
          working_text: copy?.body ?? latest?.body ?? "",
          classification: policy.classification,
          audience: policy.audience,
          published: published
            ? {
                id: published.id,
                revision: published.revision,
                published_at: iso(published.publishedAt),
                body: published.body,
              }
            : null,
          versions: versions.map((version) => ({
            id: version.id,
            revision: version.revision,
            status: version.status,
            source: version.source,
            drift_fact:
              version.driftFact !== null && isOneOf(POLICY_FACTS, version.driftFact)
                ? version.driftFact
                : null,
          })),
          controls: links.map((link) => ({
            control_id: link.controlId,
            scf_id: controls.find((control) => control.id === link.controlId)?.scfId ?? null,
            evidence_code: link.evidenceCode,
            evidence_name: evidence.find((item) => item.code === link.evidenceCode)?.name ?? null,
          })),
        };
      }),
  };
}
