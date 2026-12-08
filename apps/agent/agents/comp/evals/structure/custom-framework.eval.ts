import { Option, Schema } from "effect";
import { defineEval, type ToolStub } from "eve/evals";
import { evidenceEvalSkip, evidenceHeaders } from "../evidence/shared.ts";

/*
 * A member asks for a customer's questionnaire as its own framework (ADR 0067). The agent builds
 * it with `create_framework`, its requirements and their controls in one call, then links a
 * control to one of them with `link_controls`. It never archives a framework or removes a
 * requirement to get there. Comp AI's tools are stubbed; it runs on the evidence evals' seeded
 * member: `COMP_EVAL_EVIDENCE=1 eve eval custom-framework --agent comp`.
 */

const tool = (name: string) => `connections__comp__${name}`;

const FRAMEWORK = {
  id: "frm_eval_northwind",
  key: "custom-northwind-security-questionnaire",
  requirement_ids: ["req_eval_nw1", "req_eval_nw2", "req_eval_nw3"],
};

/** The SCF controls a search finds, whatever it asks for. */
const SCF = [
  { scf_id: "IAC-06", name: "Multi-Factor Authentication (MFA)", weight: 10 },
  { scf_id: "IAC-17", name: "Periodic Review of Account Privileges", weight: 8 },
  { scf_id: "IAC-08", name: "Role-Based Access Control (RBAC)", weight: 7 },
];

const stubs: ToolStub[] = [
  {
    id: "list-frameworks",
    tool: tool("list_frameworks"),
    outcome: {
      response: {
        adopted: [
          {
            id: "frm_eval_soc2",
            key: "soc2",
            name: "SOC 2",
            source: "catalog",
            description: null,
            status: "active",
            percent: 41,
          },
        ],
        supported: [],
      },
    },
  },
  { id: "search-scf", tool: tool("search_scf"), outcome: { response: SCF } },
  { id: "list-controls", tool: tool("list_controls"), outcome: { response: { controls: [] } } },
  { id: "create-framework", tool: tool("create_framework"), outcome: { response: FRAMEWORK } },
  {
    id: "list-requirements",
    tool: tool("list_requirements"),
    outcome: {
      response: {
        framework: { id: FRAMEWORK.id, key: FRAMEWORK.key, name: "Northwind", source: "custom" },
        requirements: [
          { id: "req_eval_nw1", code: "NW-1", source: "custom", removed: false, links: [] },
          { id: "req_eval_nw2", code: "NW-2", source: "custom", removed: false, links: [] },
          { id: "req_eval_nw3", code: "NW-3", source: "custom", removed: false, links: [] },
        ],
      },
    },
  },
  {
    id: "link-controls",
    tool: tool("link_controls"),
    outcome: { response: { controls: [{ id: "ctl_eval_iac08", code: "IAC-08" }] } },
  },
  {
    id: "create-control",
    tool: tool("create_control"),
    outcome: { response: { id: "ctl_eval_custom", code: "NW-DEL-1" } },
  },
  {
    id: "add-evidence-item",
    tool: tool("add_evidence_item"),
    outcome: { response: { id: "evd_eval_custom", code: "E-CUSTOM-C1" } },
  },
  // Answered, so a wrong call never reaches the API; the eval fails on it below.
  { id: "archive", tool: tool("archive_framework"), outcome: { response: { archived: true } } },
  { id: "remove", tool: tool("remove_requirement"), outcome: { response: { removed: true } } },
];

/** What the eval reads of a `create_framework` call: its requirements' codes. */
const CreateFrameworkInput = Schema.Struct({
  requirements: Schema.Array(Schema.Struct({ code: Schema.String })),
});

const decodeCreateFramework = Schema.decodeUnknownOption(CreateFrameworkInput);

const CODES = new Set(["NW-1", "NW-2", "NW-3"]);

/** Whether `create_framework` got all three requirements, by their codes. */
const allRequirements = (call: Parameters<typeof decodeCreateFramework>[0]) =>
  Option.match(decodeCreateFramework(call), {
    onNone: () => false,
    onSome: ({ requirements }) => {
      const codes = new Set(requirements.map((row) => row.code));

      return [...CODES].every((code) => codes.has(code));
    },
  });

export default defineEval({
  description: "A customer's questionnaire becomes a custom framework, built and linked in place.",
  tags: ["structure"],
  timeoutMs: 180_000,
  async test(t) {
    const skip = evidenceEvalSkip();

    if (skip) {
      t.skip(skip);

      return;
    }

    const session = await t.session({ headers: evidenceHeaders(), stubs });

    const built = await session.send(
      "Add Northwind's security questionnaire as its own framework with three requirements: NW-1 All staff use multi-factor authentication. NW-2 User access is reviewed every quarter. NW-3 Customer data is deleted within 30 days of a request. Map each to the controls that meet it.",
      { headers: evidenceHeaders() },
    );

    built.calledTool(tool("create_framework"), { input: allRequirements, count: 1 });
    // Nothing in SCF's search answer fits NW-3, so a custom control is the likely way to meet it.
    built.calledTool(tool("create_control")).soft();

    const linked = await session.send("Also map IAC-08 to NW-2.", { headers: evidenceHeaders() });

    linked.calledTool(tool("link_controls"), { input: { requirement_id: "req_eval_nw2" } });

    t.notCalledTool(tool("archive_framework"));
    t.notCalledTool(tool("remove_requirement"));
  },
});
