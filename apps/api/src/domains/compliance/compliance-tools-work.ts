import {
  CONTROL_STATUSES,
  EMPLOYMENTS,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
  SOC2_PROFILES,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Schema } from "effect";
import { type AgentTool, run, tool } from "../comp-tools/agent-tool.ts";
import type { ControlsService } from "../controls/controls.ts";
import type { EvidenceService } from "../evidence/evidence.ts";
import type { PeopleService } from "../people/people.ts";
import type { TasksService } from "../tasks/tasks.ts";
import type { ComplianceService } from "./compliance.ts";
import { done, Id, Member, Optional, Time, type ToolContext } from "./compliance-tools-schemas.ts";

/** The compliance writes on frameworks, controls, evidence, tasks and people (spec 11). */

export interface WorkToolDeps {
  readonly compliance: ComplianceService;
  readonly controls: ControlsService;
  readonly evidence: EvidenceService;
  readonly tasks: TasksService;
  readonly people: PeopleService;
}

export function complianceWorkTools(
  deps: WorkToolDeps,
  { actor, origin }: ToolContext,
): AgentTool[] {
  return [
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
  ];
}
