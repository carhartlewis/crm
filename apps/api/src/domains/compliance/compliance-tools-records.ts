import {
  REVIEW_FREQUENCIES,
  RISK_STATUSES,
  RISK_TREATMENTS,
  VENDOR_CRITICALITIES,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Schema } from "effect";
import { type AgentTool, tool } from "../comp-tools/agent-tool.ts";
import type { EvidenceService } from "../evidence/evidence.ts";
import type { PeopleService } from "../people/people.ts";
import type { PoliciesService } from "../policies/policies.ts";
import { draftPolicyVersionTool } from "../policies/policies-tools.ts";
import type { RisksService } from "../risks/risks.ts";
import type { VendorsService } from "../vendors/vendors.ts";
import type { ComplianceService } from "./compliance.ts";
import { type StructureToolDeps, structureRemovalTools } from "./compliance-tools-structure.ts";
import {
  done,
  Id,
  Level,
  Member,
  Optional,
  Scores,
  Time,
  type ToolContext,
} from "./compliance-tools-schemas.ts";

/**
 * The compliance writes on policies, vendors and risks, and the destructive ones (spec 11), with
 * the structure removals (ADR 0067). A workflow's steps never get `publish_policy`, `accept_risk`
 * or a structure edit.
 */

export interface RecordToolDeps extends StructureToolDeps {
  readonly compliance: ComplianceService;
  readonly evidence: EvidenceService;
  readonly people: PeopleService;
  readonly policies: PoliciesService;
  readonly vendors: VendorsService;
  readonly risks: RisksService;
}

export function complianceRecordTools(deps: RecordToolDeps, context: ToolContext): AgentTool[] {
  const { actor, fromWorkflow } = context;

  const writes: AgentTool[] = [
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
    ...structureRemovalTools(deps, context),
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
  const approvals: AgentTool[] = fromWorkflow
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

  return [...writes, ...approvals];
}
