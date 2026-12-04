import {
  EMPLOYMENTS,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
  REVIEW_FREQUENCIES,
  RISK_STATUSES,
  RISK_TREATMENTS,
  SOC2_PROFILES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  VENDOR_CRITICALITIES,
  VENDOR_STATUSES,
  CONTROL_STATES,
  CONTROL_STATUSES,
} from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { LocalTool } from "@comp/integrations/gateway";
import { Effect, Schema } from "effect";
import type { ComplianceService } from "./Compliance.ts";
import type { Origin } from "./compliance/context.ts";
import type { ComplianceReads } from "./compliance/reads.ts";
import type { ControlsService } from "./Controls.ts";
import type { EvidenceService } from "./Evidence.ts";
import type { EnrichmentToolCaller } from "./enrichment-tools.ts";
import type { PeopleService } from "./People.ts";
import type { PoliciesService } from "./Policies.ts";
import { draftPolicyVersionTool, policyTemplateTools } from "./policies-tools.ts";
import type { RisksService } from "./Risks.ts";
import type { TasksService } from "./Tasks.ts";
import type { VendorsService } from "./Vendors.ts";
import { run, tool } from "./comp-tools.ts";

/**
 * The compliance tools on the gateway (spec 11): `comp__<tool>`, registered in `compTools`. Each
 * runs as the caller through the same services as the HttpApi, so the permissions of spec 12
 * hold. Reads carry `readOnlyHint`; writes that can make a control fail, change what people must
 * acknowledge or stop a finding from blocking are destructive, so Auto asks first. A workflow's
 * steps never get `publish_policy` or `accept_risk`.
 */

export interface ComplianceToolDeps {
  readonly reads: ComplianceReads;
  readonly compliance: ComplianceService;
  readonly controls: ControlsService;
  readonly evidence: EvidenceService;
  readonly tasks: TasksService;
  readonly people: PeopleService;
  readonly policies: PoliciesService;
  readonly vendors: VendorsService;
  readonly risks: RisksService;
}

/** An evidence row as `ComplianceReads.evidence` gives it. */
type EvidenceRow = Effect.Success<ReturnType<ComplianceReads["evidence"]>>[number];

/** What the agent does with a domain's items; a tool answer is read when the choice is made. */
const EVIDENCE_HOW =
  "Attach every capture to every item here it supports, even in part: auditors accept screenshots and exports. Then look for more: whatever in the system would prove the items still without proof, open it, capture it and attach it.";

/** What the agent does with the domains. */
const DOMAINS_HOW =
  "Judge from what you saw in the system which of these domains it can hold evidence for, then call list_evidence again with all of them.";

const evidenceLine = (row: EvidenceRow) =>
  `${row.id} ${row.code} ${row.name} · ${row.frequency} · ${row.status} · ${row.controls.join(" ")}${row.shows ? ` — ${row.shows}` : ""}`;

/** An item's SCF domain: `E-IAC-04` and `ATT-IAC-13.1` are both IAC's. */
const domainOf = (code: string) => code.split("-")[1] ?? "";

/** `list_evidence` for some domains: every row as one line, and what to do with them. */
export const evidenceAnswer = (rows: readonly EvidenceRow[]) => ({
  count: rows.length,
  how: EVIDENCE_HOW,
  items: rows.map(evidenceLine),
});

/**
 * `list_evidence` without domains: the domains the workspace has items in, with their names and
 * how many lack current proof, so the agent chooses where a system's evidence belongs.
 */
export function domainsAnswer(rows: readonly EvidenceRow[], names: ReadonlyMap<string, string>) {
  const counts = new Map<string, { total: number; open: number }>();

  for (const row of rows) {
    const count = counts.get(domainOf(row.code)) ?? { total: 0, open: 0 };

    counts.set(domainOf(row.code), {
      total: count.total + 1,
      open: count.open + (row.status === "current" ? 0 : 1),
    });
  }

  return {
    how: DOMAINS_HOW,
    domains: [...counts.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(
        ([code, count]) =>
          `${code} ${names.get(code) ?? code} · ${count.total} ${count.total === 1 ? "item" : "items"}, ${count.open} without current proof`,
      ),
  };
}

const Id = (description: string) => Schema.String.annotate({ description });

const Optional = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({ description });

const Time = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description: `${description} An ISO date or time; null clears it.`,
  });

const Member = Schema.optional(Schema.NullOr(Schema.String)).annotate({
  description: "A member's user id from comp__list_members; null leaves it unassigned.",
});

const Limit = Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })));

const Level = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

const Scores = {
  inherent_likelihood: Schema.optional(Schema.NullOr(Level)),
  inherent_impact: Schema.optional(Schema.NullOr(Level)),
  residual_likelihood: Schema.optional(Schema.NullOr(Level)),
  residual_impact: Schema.optional(Schema.NullOr(Level)),
};

const done = <A, V>(effect: Effect.Effect<A, { readonly message: string }>, value: V) =>
  run(effect.pipe(Effect.as(value)));

export function complianceTools(
  deps: ComplianceToolDeps,
  caller: EnrichmentToolCaller,
): readonly LocalTool[] {
  const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };
  const origin: Origin = caller.origin === "workflow" ? "workflow" : "agent";
  const fromWorkflow = caller.origin === "workflow";

  const reads: LocalTool[] = [
    tool(
      {
        name: "list_frameworks",
        description:
          "The workspace's frameworks (SOC 2, ISO 27001 and others) with their scores: percent, met and scored requirements. Also lists the frameworks it can adopt.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () => run(deps.reads.frameworks(actor)),
    ),
    tool(
      {
        name: "get_framework_score",
        description:
          "One framework's score: percent, met of scored requirements, and the ten weakest requirements with the controls that hold them back. Pass its id or key, such as soc2.",
        readOnly: true,
        input: Schema.Struct({ framework: Id("A framework id or key, such as soc2 or iso27001.") }),
      },
      (input) => run(deps.reads.frameworkScore(actor, input.framework)),
    ),
    tool(
      {
        name: "list_controls",
        description:
          "The workspace's controls in scope, by SCF id, with status, state, evidence status, owner and open signals. Filter by framework, state, owner or SCF domain such as IAC.",
        readOnly: true,
        input: Schema.Struct({
          framework: Schema.optional(Schema.String),
          state: Schema.optional(Schema.Literals(CONTROL_STATES)),
          owner_user_id: Schema.optional(Schema.String),
          domain: Schema.optional(Schema.String),
          limit: Limit,
        }),
      },
      (input) =>
        run(
          deps.reads.controls(actor, {
            framework: input.framework,
            state: input.state,
            ownerUserId: input.owner_user_id,
            domain: input.domain,
            limit: input.limit,
          }),
        ),
    ),
    tool(
      {
        name: "list_evidence",
        description:
          "The workspace's evidence items. Without `domains`: its SCF domains with their names and how many items lack current proof, to choose from. With `domains`: their items, sorted by code, one line each: `<id> <code> <name> · <frequency> · <status> · <SCF controls> — <what it must show>`.",
        readOnly: true,
        input: Schema.Struct({
          domains: Schema.optional(
            Schema.Array(Schema.String).annotate({
              description: "SCF domain codes from the first call's answer.",
            }),
          ),
        }),
      },
      (input) =>
        input.domains?.length
          ? run(deps.reads.evidence(actor, input.domains).pipe(Effect.map(evidenceAnswer)))
          : run(
              Effect.all([deps.reads.evidence(actor), deps.reads.scfDomains(actor)]).pipe(
                Effect.map(([rows, names]) => domainsAnswer(rows, names)),
              ),
            ),
    ),
    tool(
      {
        name: "get_control",
        description:
          "One control by id (ctl_…) or SCF id (IAC-02): its text, status, owner, state, evidence items with their status, live signals, and the requirements of each framework it serves.",
        readOnly: true,
        input: Schema.Struct({ id: Id("A control id or SCF id.") }),
      },
      (input) => run(deps.reads.control(actor, input.id)),
    ),
    tool(
      {
        name: "search_scf",
        description:
          "Search the SCF control catalog by id (IAC-02) or words in the name. Answers SCF ids, names, weights and descriptions.",
        readOnly: true,
        input: Schema.Struct({ query: Schema.String, limit: Limit }),
      },
      (input) => run(deps.reads.searchScf(actor, input.query, input.limit ?? 20)),
    ),
    tool(
      {
        name: "list_tasks",
        description:
          "The workspace's tasks, open and in progress unless a status is given. Tasks with a producer starting hub: close by themselves when their source is resolved. A hub task is one per kind of work, such as Publish and approve policies; its `items` are the open records it covers, each with its own title, assignee, due date and links.",
        readOnly: true,
        input: Schema.Struct({
          status: Schema.optional(Schema.Literals(TASK_STATUSES)),
          assignee_user_id: Schema.optional(Schema.String),
          limit: Limit,
        }),
      },
      (input) =>
        run(
          deps.reads.tasks(actor, {
            status: input.status,
            assignee: input.assignee_user_id,
            limit: input.limit,
          }),
        ),
    ),
    tool(
      {
        name: "list_people",
        description:
          "The people who work for the workspace's company, with their status and checks (background check, policy acknowledgement, security awareness, departure).",
        readOnly: true,
        input: Schema.Struct({
          id: Schema.optional(Id("The person whose checks to read")),
          status: Schema.optional(Schema.Literals(PERSON_STATUSES)),
          limit: Limit,
        }),
      },
      (input) => run(deps.reads.people(actor, input)),
    ),
    tool(
      {
        name: "list_policies",
        description: "The workspace's policies with status, owner, approver and next review date.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () => run(deps.reads.policies(actor)),
    ),
    tool(
      {
        name: "get_policy",
        description:
          "One policy with its published version's text (Markdown), the tool facts that text names, its versions and the controls it proves.",
        readOnly: true,
        input: Schema.Struct({ id: Id("A policy id, such as pol_…") }),
      },
      (input) => run(deps.reads.policy(actor, input.id)),
    ),
    ...policyTemplateTools(),
    tool(
      {
        name: "list_vendors",
        description: "The workspace's vendors with criticality, status, owner and review date.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () => run(deps.reads.vendors(actor)),
    ),
    tool(
      {
        name: "get_vendor",
        description:
          "One vendor with its details, its security reports and their validity, and its connections. Never returns credentials.",
        readOnly: true,
        input: Schema.Struct({ id: Id("A vendor id, such as vnd_…") }),
      },
      (input) => run(deps.reads.vendor(actor, input.id)),
    ),
    tool(
      {
        name: "list_risks",
        description: "The workspace's open risks, or those of a status, with treatment and owner.",
        readOnly: true,
        input: Schema.Struct({ status: Schema.optional(Schema.Literals(RISK_STATUSES)) }),
      },
      (input) => run(deps.reads.risks(actor, input)),
    ),
    tool(
      {
        name: "get_risk",
        description:
          "One risk with its scores, treatment, linked controls and acceptances with their expiry.",
        readOnly: true,
        input: Schema.Struct({ id: Id("A risk id, such as rsk_…") }),
      },
      (input) => run(deps.reads.risk(actor, input.id)),
    ),
  ];

  const writes: LocalTool[] = [
    tool(
      {
        name: "adopt_framework",
        description:
          "Adopt a framework by key (soc2, iso27001, hipaa-security, gdpr), or restore an archived one. SOC 2 takes profiles beside security. Owners and admins only.",
        readOnly: false,
        input: Schema.Struct({
          key: Schema.String,
          profiles: Schema.optional(Schema.Array(Schema.Literals(SOC2_PROFILES))),
        }),
      },
      (input) => run(deps.compliance.adopt(actor, input)),
    ),
    tool(
      {
        name: "update_control",
        description:
          "Change a control's status (not_started, in_progress, implemented, inherited, not_applicable with a reason), owner or notes. The hub derives its state.",
        readOnly: false,
        input: Schema.Struct({
          id: Id("A control id, such as ctl_…"),
          status: Schema.optional(Schema.Literals(CONTROL_STATUSES)),
          not_applicable_reason: Optional(
            "Why the control does not apply; required with not_applicable.",
          ),
          owner_user_id: Member,
          notes: Optional("Notes for the control."),
        }),
      },
      ({ id, ...input }) => done(deps.controls.updateControl(actor, id, input), { updated: true }),
    ),
    tool(
      {
        name: "add_evidence_proof",
        description:
          "Add proof to an evidence item: a short summary of what was checked and when, with the browser capture that shows it when there is one (capture_id from the browser's capture step; its stamped PDF becomes the proof's file). It lasts one period of the item's frequency.",
        readOnly: false,
        input: Schema.Struct({
          evidence_id: Id("An evidence item id, such as evd_…, from comp__get_control."),
          summary: Schema.String.annotate({ description: "At most 300 characters." }),
          collected_at: Schema.optional(Schema.String),
          capture_id: Schema.optional(
            Schema.String.annotate({
              description:
                "A browser capture id (cap_…) that shows the evidence. When left out of collected_at, the proof counts from the capture's time.",
            }),
          ),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.evidence_proof);

        return done(
          deps.evidence.addProof(
            actor,
            input.evidence_id,
            {
              id,
              summary: input.summary,
              collected_at: input.collected_at,
              capture_id: input.capture_id,
            },
            origin,
          ),
          { id },
        );
      },
    ),
    tool(
      {
        name: "create_task",
        description:
          "Create a task, optionally linked to a control, evidence item, risk, person, vendor or policy.",
        readOnly: false,
        input: Schema.Struct({
          title: Schema.String,
          description: Optional("At most 4 KB."),
          priority: Schema.optional(Schema.Literals(TASK_PRIORITIES)),
          assignee_user_id: Member,
          due_at: Time("When it is due."),
          control_id: Schema.optional(Schema.String),
          evidence_id: Schema.optional(Schema.String),
          risk_id: Schema.optional(Schema.String),
          person_id: Schema.optional(Schema.String),
          vendor_id: Schema.optional(Schema.String),
          policy_id: Schema.optional(Schema.String),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.task);

        return done(deps.tasks.create(actor, { ...input, id }, origin), { id });
      },
    ),
    tool(
      {
        name: "update_task",
        description:
          "Change a task's title, description, status, priority, assignee or due date. A task the hub opened closes by itself and refuses done and canceled.",
        readOnly: false,
        input: Schema.Struct({
          id: Id("A task id, such as tsk_…"),
          title: Schema.optional(Schema.String),
          description: Optional("At most 4 KB."),
          status: Schema.optional(Schema.Literals(TASK_STATUSES)),
          priority: Schema.optional(Schema.Literals(TASK_PRIORITIES)),
          assignee_user_id: Member,
          due_at: Time("When it is due."),
        }),
      },
      ({ id, ...input }) => done(deps.tasks.update(actor, id, input), { updated: true }),
    ),
    tool(
      {
        name: "add_person",
        description: "Add someone who works for the company, by name and work email.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          email: Schema.String,
          title: Optional("Their job title."),
          department: Optional("Their department."),
          manager_person_id: Optional("Their manager's person id."),
          employment: Schema.optional(Schema.Literals(EMPLOYMENTS)),
          status: Schema.optional(Schema.Literals(PERSON_STATUSES)),
          started_at: Time("When they started."),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.person);

        return done(deps.people.create(actor, { ...input, id }), { id });
      },
    ),
    tool(
      {
        name: "update_person",
        description:
          "Change a person's details or status (joining, active, leaving, left). Set left_at when they leave.",
        readOnly: false,
        input: Schema.Struct({
          id: Id("A person id, such as psn_…"),
          name: Schema.optional(Schema.String),
          email: Schema.optional(Schema.String),
          title: Optional("Their job title."),
          department: Optional("Their department."),
          manager_person_id: Optional("Their manager's person id."),
          employment: Schema.optional(Schema.Literals(EMPLOYMENTS)),
          status: Schema.optional(Schema.Literals(PERSON_STATUSES)),
          started_at: Time("When they started."),
          left_at: Time("When they left."),
        }),
      },
      ({ id, ...input }) => done(deps.people.update(actor, id, input), { updated: true }),
    ),
    tool(
      {
        name: "record_person_check",
        description:
          "Record a check on a person: a background check, a security awareness course or a departure, passed, failed or exempt, with an optional expiry. Recording the same kind again updates it.",
        readOnly: false,
        input: Schema.Struct({
          person_id: Id("A person id, such as psn_…"),
          kind: Schema.Literals(PERSON_CHECK_KINDS),
          status: Schema.Literals(PERSON_CHECK_STATUSES),
          subject_id: Optional("A course key or device id, when the kind has one."),
          valid_until: Time("When the check expires."),
        }),
      },
      ({ person_id, ...input }) => {
        const id = createId(ID_PREFIXES.person_check);

        return done(deps.people.recordCheck(actor, person_id, { ...input, id }), {
          recorded: true,
        });
      },
    ),
    tool(
      {
        name: "create_policy",
        description: "Create a policy. Draft its text with comp__draft_policy_version.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          description: Optional("What the policy covers."),
          owner_user_id: Member,
          approver_user_id: Member,
          review_frequency: Schema.optional(Schema.Literals(REVIEW_FREQUENCIES)),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.policy);

        return done(deps.policies.create(actor, { ...input, id }), { id });
      },
    ),
    draftPolicyVersionTool(deps, actor),
    tool(
      {
        name: "create_vendor",
        description: "Add a vendor by name and domain, with its criticality.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          domain: Optional("Such as okta.com."),
          criticality: Schema.optional(Schema.Literals(VENDOR_CRITICALITIES)),
          owner_user_id: Member,
          data_shared: Schema.optional(Schema.Array(Schema.String)),
          is_subprocessor: Schema.optional(Schema.Boolean),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.vendor);

        return done(deps.vendors.create(actor, { ...input, id }), { id });
      },
    ),
    tool(
      {
        name: "update_vendor",
        description:
          "Change a vendor's details, status (in_review, approved, active), criticality, owner or review date.",
        readOnly: false,
        input: Schema.Struct({
          id: Id("A vendor id, such as vnd_…"),
          name: Schema.optional(Schema.String),
          domain: Optional("Such as okta.com."),
          criticality: Schema.optional(Schema.Literals(VENDOR_CRITICALITIES)),
          status: Schema.optional(
            Schema.Literals(VENDOR_STATUSES.filter((status) => status !== "archived")),
          ),
          owner_user_id: Member,
          data_shared: Schema.optional(Schema.Array(Schema.String)),
          is_subprocessor: Schema.optional(Schema.Boolean),
          review_due_at: Time("When the vendor is next reviewed."),
        }),
      },
      ({ id, ...input }) => done(deps.vendors.update(actor, id, input), { updated: true }),
    ),
    tool(
      {
        name: "create_risk",
        description:
          "Add a risk with its owner, treatment, review date, scores from 1 to 5 and the controls it threatens.",
        readOnly: false,
        input: Schema.Struct({
          title: Schema.String,
          description: Optional("What could happen."),
          category: Optional("A category."),
          scf_risk_id: Optional("An SCF risk, such as R-AC-4."),
          owner_user_id: Member,
          treatment: Schema.optional(Schema.Literals(RISK_TREATMENTS)),
          treatment_note: Optional("How it is treated."),
          review_due_at: Time("When it is next reviewed."),
          control_ids: Schema.optional(Schema.Array(Schema.String)),
          ...Scores,
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.risk);

        return done(deps.risks.create(actor, { ...input, id }), { id });
      },
    ),
    tool(
      {
        name: "update_risk",
        description:
          "Change a risk's details, owner, treatment, status, review date, scores or linked controls.",
        readOnly: false,
        input: Schema.Struct({
          id: Id("A risk id, such as rsk_…"),
          title: Schema.optional(Schema.String),
          description: Optional("What could happen."),
          category: Optional("A category."),
          owner_user_id: Member,
          treatment: Schema.optional(Schema.Literals(RISK_TREATMENTS)),
          treatment_note: Optional("How it is treated."),
          status: Schema.optional(Schema.Literals(RISK_STATUSES)),
          review_due_at: Time("When it is next reviewed."),
          control_ids: Schema.optional(Schema.Array(Schema.String)),
          ...Scores,
        }),
      },
      ({ id, ...input }) => done(deps.risks.update(actor, id, input), { updated: true }),
    ),
    tool(
      {
        name: "archive_framework",
        description:
          "Archive a framework: it leaves the scores and trust claims; its rows stay. Owners and admins only.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({ id: Id("A framework id, such as frm_…") }),
      },
      (input) => done(deps.compliance.archive(actor, input.id), { archived: true }),
    ),
    tool(
      {
        name: "revoke_evidence_proof",
        description:
          "Revoke a proof that a member, the agent or a workflow added. It can make its control fail.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({ id: Id("A proof id, such as prf_…"), reason: Schema.String }),
      },
      (input) => done(deps.evidence.revokeProof(actor, input.id, input.reason), { revoked: true }),
    ),
    tool(
      {
        name: "archive_record",
        description: "Archive a person, policy, vendor or risk. Owners and admins only.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({
          kind: Schema.Literals(["person", "policy", "vendor", "risk"]),
          id: Schema.String,
        }),
      },
      (input) => {
        const archived = { archived: true };

        switch (input.kind) {
          case "person":
            return done(deps.people.update(actor, input.id, { archived: true }), archived);
          case "policy":
            return done(deps.policies.update(actor, input.id, { archived: true }), archived);
          case "vendor":
            return done(deps.vendors.update(actor, input.id, { archived: true }), archived);
          case "risk":
            return done(deps.risks.update(actor, input.id, { archived: true }), archived);
        }
      },
    ),
  ];

  // A workflow's own steps never publish a policy or accept a risk (spec 11).
  const approvals: LocalTool[] = fromWorkflow
    ? []
    : [
        tool(
          {
            name: "publish_policy",
            description:
              "Publish a draft version of a policy. It replaces the version every person must acknowledge. Its approver, owners and admins only.",
            readOnly: false,
            destructive: true,
            input: Schema.Struct({
              policy_id: Id("A policy id, such as pol_…"),
              version_id: Id("A draft version id, such as plv_…"),
            }),
          },
          (input) =>
            done(deps.policies.publish(actor, input.policy_id, input.version_id), {
              published: true,
            }),
        ),
        tool(
          {
            name: "accept_risk",
            description:
              "Accept a risk until a date at most 365 days away, with its residual scores. It stops a linked finding from blocking evidence until then. Owners and admins only.",
            readOnly: false,
            destructive: true,
            input: Schema.Struct({
              risk_id: Id("A risk id, such as rsk_…"),
              expires_at: Schema.String.annotate({
                description: "An ISO date at most 365 days away.",
              }),
              residual_likelihood: Level,
              residual_impact: Level,
              note: Optional("Why the risk is accepted."),
            }),
          },
          ({ risk_id, ...input }) => {
            const id = createId(ID_PREFIXES.risk_acceptance);

            return done(deps.risks.accept(actor, risk_id, { ...input, id }), { id });
          },
        ),
      ];

  return [...reads, ...writes, ...approvals];
}
