import {
  PERSON_STATUSES,
  RISK_STATUSES,
  TASK_STATUSES,
  CONTROL_STATES,
} from "@comp/core/compliance";
import { Effect, Schema } from "effect";
import { type AgentTool, run, tool } from "../comp-tools/agent-tool.ts";
import { policyTemplateTools } from "../policies/policies-tools.ts";
import type { ComplianceReadsService } from "./compliance-reads.ts";
import { Id, Limit, type ToolContext } from "./compliance-tools-schemas.ts";

/** The compliance reads on the gateway (spec 11): each carries `readOnlyHint`. */

/** An evidence row as `ComplianceReads.evidence` gives it. */
type EvidenceRow = Effect.Success<ReturnType<ComplianceReadsService["evidence"]>>[number];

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

export function complianceReadTools(
  deps: { readonly reads: ComplianceReadsService },
  { actor }: ToolContext,
): AgentTool[] {
  return [
    tool(
      {
        name: "list_frameworks",
        description:
          "The workspace's frameworks (SOC 2, ISO 27001, custom ones and others) with their id, key, source (catalog or custom), description and scores: percent, met and scored requirements. Also lists the catalog frameworks it can adopt.",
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
        name: "list_requirements",
        description:
          "One framework's requirements in order: id, code, name, parent code, source, whether it is mapped and scored, and its linked controls (control_id, code, name, relationship, strength). Removed requirements only with include_removed. Read it before changing a framework's structure.",
        readOnly: true,
        input: Schema.Struct({
          framework: Id("A framework id or key from comp__list_frameworks, such as soc2."),
          include_removed: Schema.optional(Schema.Boolean),
        }),
      },
      (input) =>
        run(
          deps.reads.requirements(actor, {
            framework: input.framework,
            includeRemoved: input.include_removed,
          }),
        ),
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
          "One control by id (ctl_…) or code (an SCF id such as IAC-02, or a custom control's code): its text, status, owner, state, evidence items with their status, live signals, and the requirements of each framework it serves.",
        readOnly: true,
        input: Schema.Struct({ id: Id("A control id or code.") }),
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
}
