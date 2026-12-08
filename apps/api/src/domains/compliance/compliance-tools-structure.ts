import {
  CONTROL_CADENCES,
  CUSTOM_CONTROL_WEIGHT,
  CUSTOM_LINK_DEFAULTS,
  EVIDENCE_FREQUENCIES,
  RELATIONSHIPS,
} from "@comp/core/compliance";
import { Effect, Schema } from "effect";
import { type AgentTool, run, tool } from "../comp-tools/agent-tool.ts";
import type { StructureService } from "../structure/structure.ts";
import { Id, Optional, type ToolContext } from "./compliance-tools-schemas.ts";

/**
 * The structure edits on the gateway (ADR 0067): custom frameworks, requirements, links, custom
 * controls and evidence items, on any framework. Owners and admins only. Removals and unlinks are
 * destructive, so Auto asks first; everything else is a plain change, and a removal can be
 * restored. A workflow's steps get none of them: a step runs unattended with its writes granted
 * up front, so nothing would ask before it rewrites what a framework requires.
 */

export interface StructureToolDeps {
  readonly structure: StructureService;
}

const MANAGERS = "Owners and admins only.";

/** A write's answer without its txid, which the agent has no use for. */
const written = <A extends { readonly txid: number }, E extends { readonly message: string }>(
  effect: Effect.Effect<A, E>,
) => run(effect.pipe(Effect.map(({ txid: _txid, ...result }) => result)));

const OneToTen = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }));

const Link = Schema.Struct({
  control: Schema.String.annotate({
    description:
      "A control id (ctl_…), a control's code, or an SCF id such as IAC-02. An SCF control the workspace lacks is copied from the catalog with its evidence items.",
  }),
  relationship: Schema.optional(Schema.Literals(RELATIONSHIPS)).annotate({
    description: `How the control meets the requirement; ${CUSTOM_LINK_DEFAULTS.relationship} when left out.`,
  }),
  strength: Schema.optional(OneToTen).annotate({
    description: `How much the control counts toward the requirement, 1 to 10; ${CUSTOM_LINK_DEFAULTS.strength} when left out.`,
  }),
});

const Links = Schema.Array(Link).annotate({
  description: "Every control to link, in one call.",
});

const RequirementCode = Schema.String.annotate({
  description: "Unique among the framework's live requirements, such as AC-1 or 4.2.",
});

const ParentCode = Optional("The code of the requirement it hangs under; null for none.");

const Requirement = Schema.Struct({
  code: RequirementCode,
  name: Optional("A short name."),
  text: Optional("What the requirement asks for."),
  parent_code: ParentCode,
  controls: Schema.optional(Links),
});

const Requirements = Schema.Array(Requirement).annotate({
  description: "Every requirement to add, in one call, each with the controls that meet it.",
});

const Cadence = Schema.optional(Schema.NullOr(Schema.Literals(CONTROL_CADENCES))).annotate({
  description: "How often the control is checked; null for no set cadence.",
});

const Weight = Schema.optional(OneToTen).annotate({
  description: `How much the control counts in a score, 1 to 10; ${CUSTOM_CONTROL_WEIGHT} for a new control when left out.`,
});

const ControlCode = Schema.String.annotate({
  description:
    "Capitals, digits, '.', '_' or '-', such as ACME-AC-1; never the shape of an SCF id such as IAC-02. CUSTOM-<n> when left out.",
});

const ControlIds = Schema.Array(Schema.String).annotate({
  description:
    "Control ids (ctl_…) from comp__list_controls, comp__get_control or a write's answer.",
});

/** The structure writes that only add or change, in the work list. */
export function structureWorkTools(
  deps: StructureToolDeps,
  { actor, fromWorkflow }: ToolContext,
): AgentTool[] {
  if (fromWorkflow) return [];

  return [
    tool(
      {
        name: "create_framework",
        description: `Create a custom framework, such as an internal standard or a customer's questionnaire, with all its requirements and their controls in one call. It scores by its requirements. Answers its id, key and requirement ids in order. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          description: Optional("What the framework is for."),
          requirements: Schema.optional(Requirements),
        }),
      },
      (input) => written(deps.structure.createFramework(actor, input)),
    ),
    tool(
      {
        name: "update_framework",
        description: `Change any framework's name or description. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          id: Id("A framework id (frm_…) from comp__list_frameworks."),
          name: Schema.optional(Schema.String),
          description: Optional("What the framework is for; null clears it."),
        }),
      },
      ({ id, ...input }) => written(deps.structure.updateFramework(actor, id, input)),
    ),
    tool(
      {
        name: "add_requirements",
        description: `Add requirements to any framework, catalog or custom, with the controls that meet each, in one call. Answers their ids in order. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          framework_id: Id("A framework id (frm_…) from comp__list_frameworks."),
          requirements: Requirements,
        }),
      },
      (input) =>
        written(deps.structure.addRequirements(actor, input.framework_id, input.requirements)),
    ),
    tool(
      {
        name: "update_requirement",
        description: `Change a requirement's code, name, text or parent, on any framework. The requirements under it follow a new code. Adopting again never undoes the change. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          id: Id("A requirement id (req_…) from comp__list_requirements."),
          code: Schema.optional(RequirementCode),
          name: Optional("A short name; null clears it."),
          text: Optional("What the requirement asks for; null clears it."),
          parent_code: ParentCode,
        }),
      },
      ({ id, ...input }) => written(deps.structure.updateRequirement(actor, id, input)),
    ),
    tool(
      {
        name: "restore_requirement",
        description: `Restore a removed requirement with the links it had when it was removed. Find it with comp__list_requirements and include_removed. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          id: Id("A removed requirement's id (req_…) from comp__list_requirements."),
        }),
      },
      (input) => written(deps.structure.restoreRequirement(actor, input.id)),
    ),
    tool(
      {
        name: "link_controls",
        description: `Link controls to a requirement of any framework, or change a linked control's relationship or strength. Pass every control in one call. Answers each control's id and code. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          requirement_id: Id("A requirement id (req_…) from comp__list_requirements."),
          controls: Links,
        }),
      },
      (input) => written(deps.structure.linkControls(actor, input.requirement_id, input.controls)),
    ),
    tool(
      {
        name: "create_control",
        description: `Create a custom control for what no SCF control covers; search comp__search_scf first. Link it with comp__link_controls and give it evidence with comp__add_evidence_item. Answers its id and code. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          description: Schema.String.annotate({ description: "What the control does." }),
          code: Schema.optional(ControlCode),
          domain: Schema.optional(
            Schema.String.annotate({
              description: "An SCF domain code such as IAC; CUSTOM when left out.",
            }),
          ),
          weight: Weight,
          cadence: Cadence,
          question: Optional("The question an auditor asks about it."),
        }),
      },
      (input) => written(deps.structure.createControl(actor, input)),
    ),
    tool(
      {
        name: "update_control_definition",
        description: `Change what a control is: its name, description, question, weight or cadence, and a custom control's code. Its status, owner and notes are comp__update_control's. Adopting again never undoes the change. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          id: Id("A control id (ctl_…) from comp__list_controls or comp__get_control."),
          name: Schema.optional(Schema.String),
          description: Schema.optional(Schema.String),
          question: Optional("The question an auditor asks about it; null clears it."),
          weight: Weight,
          cadence: Cadence,
          code: Schema.optional(ControlCode),
        }),
      },
      ({ id, ...input }) => written(deps.structure.updateControlDefinition(actor, id, input)),
    ),
    tool(
      {
        name: "add_evidence_item",
        description: `Add an evidence item, the proof one or more controls need, to every control it serves in one call. Answers its id and code. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          control_ids: ControlIds,
          name: Schema.String,
          frequency: Schema.Literals(EVIDENCE_FREQUENCIES).annotate({
            description: "How often new proof is due.",
          }),
          description: Optional("What the proof must show."),
        }),
      },
      (input) => written(deps.structure.addEvidenceItem(actor, input)),
    ),
    tool(
      {
        name: "update_evidence_item",
        description: `Change an evidence item's name, description or frequency, or link it to more controls. Adopting again never undoes the change. ${MANAGERS}`,
        readOnly: false,
        input: Schema.Struct({
          id: Id("An evidence item id (evd_…) from comp__get_control or comp__list_evidence."),
          name: Schema.optional(Schema.String),
          description: Optional("What the proof must show; null clears it."),
          frequency: Schema.optional(Schema.Literals(EVIDENCE_FREQUENCIES)),
          add_control_ids: Schema.optional(ControlIds),
        }),
      },
      ({ id, ...input }) => written(deps.structure.updateEvidenceItem(actor, id, input)),
    ),
  ];
}

/** The structure removals, destructive, beside archive_framework in the records list. */
export function structureRemovalTools(
  deps: StructureToolDeps,
  { actor, fromWorkflow }: ToolContext,
): AgentTool[] {
  if (fromWorkflow) return [];

  return [
    tool(
      {
        name: "remove_requirement",
        description: `Remove a requirement from its framework, with its links: it stops counting in scope and score. comp__restore_requirement brings it back. ${MANAGERS}`,
        readOnly: false,
        destructive: true,
        input: Schema.Struct({
          id: Id("A requirement id (req_…) from comp__list_requirements."),
        }),
      },
      (input) => written(deps.structure.removeRequirement(actor, input.id)),
    ),
    tool(
      {
        name: "unlink_control",
        description: `Unlink a control from a requirement: it stops counting there, and leaves scope when nothing else links it. comp__link_controls links it again. ${MANAGERS}`,
        readOnly: false,
        destructive: true,
        input: Schema.Struct({
          requirement_id: Id("A requirement id (req_…) from comp__list_requirements."),
          control_id: Id("The linked control's id (ctl_…) from the requirement's links."),
        }),
      },
      (input) =>
        written(deps.structure.unlinkControl(actor, input.requirement_id, input.control_id)),
    ),
    tool(
      {
        name: "unlink_evidence",
        description: `Unlink an evidence item from a control: the control stops needing it. comp__update_evidence_item with add_control_ids links it again. ${MANAGERS}`,
        readOnly: false,
        destructive: true,
        input: Schema.Struct({
          evidence_id: Id("An evidence item id (evd_…) from comp__get_control."),
          control_id: Id("A control id (ctl_…)."),
        }),
      },
      (input) => written(deps.structure.unlinkEvidence(actor, input.evidence_id, input.control_id)),
    ),
  ];
}
