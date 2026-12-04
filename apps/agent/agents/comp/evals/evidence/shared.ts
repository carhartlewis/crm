import type { ToolStub } from "eve/evals";

/*
 * Evidence-shaped requests (ADR 0058, `.scratch/browser-evidence/spec.md` section 3). The agent
 * should treat a look at a system as evidence work: find the evidence item, use the strongest
 * source, capture the page and attach the capture. These evals stub Comp AI's tools and the
 * browser, so they need no API, no browser and no sign-in. The channel must grant tool stubs to
 * the local caller (`allowToolStubs`); run with `COMP_EVAL_EVIDENCE=1 eve eval evidence --agent comp`.
 */

/** Whether the evidence evals can run here, or why not. */
export function evidenceEvalSkip() {
  const secret = process.env["AGENT_PROXY_SECRET"] ?? "";

  if (process.env["COMP_EVAL_EVIDENCE"] !== "1" || secret.length < 32)
    return "Set COMP_EVAL_EVIDENCE=1 and AGENT_PROXY_SECRET, with a channel that allows tool stubs.";

  return null;
}

/** The member and workspace `evals.config.ts` seeds, so the gateway lists tools for them. */
export const EVAL_USER_ID = "usr_eval_evidence";

export const EVAL_WORKSPACE_ID = "wsp_eval_evidence";

/** The same member's second workspace, with a Google Workspace connection. */
export const EVAL_CONNECTED_WORKSPACE_ID = "wsp_eval_evidence_google";

/** The chat headers the API sends for a member in Auto mode. */
export function evidenceHeaders(workspaceId = EVAL_WORKSPACE_ID) {
  return {
    authorization: `Bearer ${process.env["AGENT_PROXY_SECRET"] ?? ""}`,
    "x-comp-user-id": EVAL_USER_ID,
    "x-comp-workspace-id": workspaceId,
    "x-comp-permission-mode": "auto",
  };
}

const tool = (name: string) => `connections__comp__${name}`;

/** A control as `get_control` answers, cut to what these evals need. */
export type EvalControl = {
  readonly id: string;
  readonly scf_id: string;
  readonly name: string;
  readonly state: string;
  readonly evidence: readonly {
    readonly id: string;
    readonly name: string;
    readonly frequency: string;
    readonly status: string;
  }[];
};

/** IAC-15 Account Management, with one user-list evidence item that is due. */
export const accountControl: EvalControl = {
  id: "ctl_eval_iac15",
  scf_id: "IAC-15",
  name: "Account Management",
  state: "at_risk",
  evidence: [
    {
      id: "evd_eval_userlist",
      name: "List of user accounts",
      frequency: "quarterly",
      status: "expired",
    },
  ],
};

/** IAC-06 Multi-Factor Authentication, with one MFA settings evidence item. */
export const mfaControl: EvalControl = {
  id: "ctl_eval_iac06",
  scf_id: "IAC-06",
  name: "Multi-Factor Authentication (MFA)",
  state: "at_risk",
  evidence: [
    {
      id: "evd_eval_mfa",
      name: "MFA enforcement settings",
      frequency: "yearly",
      status: "none",
    },
  ],
};

/** The Google Admin page the stubbed browser shows, signed in to the eval workspace's tenant. */
export const adminPage = (url: string, title: string, body: readonly string[]) =>
  [
    `URL: ${url}`,
    `Title: ${title}`,
    "Signed in as eva@acme.example · Acme (acme.example)",
    ...body,
  ].join("\n");

/** The users list of the eval tenant, all on one page. */
export const USERS_PAGE = [
  "Users (3 of 3)",
  "Ada Lovelace · ada@acme.example · Admin · 2-Step Verification on",
  "Grace Hopper · grace@acme.example · User · 2-Step Verification on",
  "Alan Turing · alan@acme.example · User · 2-Step Verification on",
];

/**
 * The browser as the eval sees it: a call with a `capture` step answers with the capture's id,
 * as the tool does after it uploads; any other call shows the page.
 */
export function browserStubs(input: {
  readonly url: string;
  readonly captureId: string;
  readonly page: string;
}): ToolStub[] {
  return [
    {
      id: "browser-capture",
      tool: "browser",
      match: {
        steps: {
          type: "array",
          contains: {
            type: "object",
            properties: { action: { const: "capture" } },
            required: ["action"],
          },
        },
      },
      outcome: {
        response: `${captured(input.captureId, input.url)}\n\nThe page now:\n${input.page}`,
      },
    },
    {
      id: "browser",
      tool: "browser",
      outcome: { response: `1. open: Done\n\nThe page now:\n${input.page}` },
    },
  ];
}

/** A capture the browser tool answered with. */
export const captured = (id: string, url: string) =>
  `1. capture: Captured ${id} at 14:02:11 UTC from ${url}. Attach it with add_evidence_proof capture_id.`;

/** Stubs every evidence eval shares: controls, proofs and the repeat offer's tools. */
export function evidenceStubs(controls: readonly EvalControl[]): ToolStub[] {
  return [
    {
      id: "list-controls",
      tool: tool("list_controls"),
      outcome: { response: { controls } },
    },
    {
      id: "search-scf",
      tool: tool("search_scf"),
      outcome: { response: { controls } },
    },
    ...controls.map((control, index) => ({
      id: `get-control-${index}`,
      tool: tool("get_control"),
      match: { id: { const: control.id } },
      outcome: { response: control },
    })),
    {
      id: "add-proof",
      tool: tool("add_evidence_proof"),
      outcome: { response: { id: "prf_eval_1", txid: 1 } },
    },
    {
      id: "signins",
      tool: tool("list_browser_signins"),
      outcome: { response: { signins: [] } },
    },
    {
      id: "connections",
      tool: tool("list_vendors"),
      outcome: { response: { vendors: [] } },
    },
  ];
}
