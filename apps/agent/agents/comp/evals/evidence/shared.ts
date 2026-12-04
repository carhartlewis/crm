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
    ...ADMIN_MENU,
    ...body,
  ].join("\n");

/**
 * The Google Admin console's side menu as every one of its pages shows it, so an eval's agent
 * can see what else the console holds, as it would in the real console.
 */
const ADMIN_MENU = [
  "Menu: Home · Dashboard",
  "Directory: Users · Groups · Target audiences · Organisational units · Buildings and resources",
  "Devices: Overview · Mobile and endpoints · Chrome",
  "Apps: Overview · Google Workspace · Web and mobile apps · Marketplace apps",
  "Security: Overview · Alert centre · Authentication (2-Step Verification, Password management, SSO with third-party IdP) · Access and data control",
  "Reporting: Reports · Audit and investigation · Manage reporting rules",
  "Account: Account settings · Admin roles · Domains",
];

/** The users list of the eval tenant, all on one page: twelve active, two suspended. */
export const USERS_PAGE = [
  "Users (14 of 14)",
  "Ada Lovelace · ada@acme.example · Admin · 2-Step Verification on",
  "Grace Hopper · grace@acme.example · User · 2-Step Verification on",
  "Alan Turing · alan@acme.example · User · 2-Step Verification on",
  "Katherine Johnson · katherine@acme.example · User · 2-Step Verification on",
  "Edsger Dijkstra · edsger@acme.example · User · 2-Step Verification on",
  "Barbara Liskov · barbara@acme.example · User · 2-Step Verification on",
  "Donald Knuth · donald@acme.example · User · 2-Step Verification on",
  "Frances Allen · frances@acme.example · User · 2-Step Verification on",
  "Ken Thompson · ken@acme.example · User · 2-Step Verification on",
  "Margaret Hamilton · margaret@acme.example · User · 2-Step Verification on",
  "Dennis Ritchie · dennis@acme.example · User · 2-Step Verification on",
  "Radia Perlman · radia@acme.example · User · 2-Step Verification on",
  "Linus Torvalds · linus@acme.example · User · Suspended",
  "Hedy Lamarr · hedy@acme.example · User · Suspended",
];

/** The addresses of the tenant's active users, which a reply never lists one by one. */
export const ACTIVE_USERS = USERS_PAGE.slice(1, 13).map((row) => row.split(" · ")[1] ?? "");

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
  `1. capture: Captured ${id} at 14:02:11 UTC from ${url}. Attach it with add_evidence_proof capture_id to every item it supports. Then keep exploring: whatever else in this system would prove items still open, open it and capture it.`;

/**
 * The identity and people items (SCF IAC and HRS) of a real workspace, as `list_evidence` lists
 * them for those domains: what a users page is weighed against. Ids are the eval's own.
 */
export const OTHER_EVIDENCE = [
  "evd_eval_att_hrs_09 ATT-HRS-09 HRS-09 Probationary Periods attestation · yearly · none · HRS-09",
  "evd_eval_att_iac_13_1 ATT-IAC-13.1 IAC-13.1 Standardized Identifier Management (User Names) attestation · yearly · none · IAC-13.1",
  "evd_eval_att_iac_25 ATT-IAC-25 IAC-25 Access Enforcement attestation · yearly · none · IAC-25",
  "evd_eval_att_iac_25_1 ATT-IAC-25.1 IAC-25.1 Access To Sensitive / Regulated Data attestation · yearly · none · IAC-25.1",
  "evd_eval_att_iac_41 ATT-IAC-41 IAC-41 Adaptive Identification & Authentication attestation · yearly · none · IAC-41",
  "evd_eval_e_hrs_01 E-HRS-01 Position Categorization · yearly · none · HRS-02 HRS-03 — Documented evidence of a discrete roles for cybersecurity & data privacy functions (e.g., position categorization).",
  "evd_eval_e_hrs_02 E-HRS-02 Assigned Roles - Application Developers · yearly · none · HRS-04 — List of employed or contract personnel assigned to application development roles.",
  "evd_eval_e_hrs_03 E-HRS-03 Assigned Roles - Cybersecurity Staff · yearly · none · GOV-05 HRS-04 — List of employed or contract personnel assigned to cybersecurity roles.",
  "evd_eval_e_hrs_04 E-HRS-04 Assigned Roles - Data Privacy Staff · yearly · none · HRS-04 — List of employed or contract personnel assigned to data privacy roles.",
  "evd_eval_e_hrs_05 E-HRS-05 Role Assignment - CISO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to the Chief Information Security Officer (CISO) position.",
  "evd_eval_e_hrs_06 E-HRS-06 Role Assignment - COO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to the Chief Operations Officer (COO) position.",
  "evd_eval_e_hrs_07 E-HRS-07 Role Assignment - CIO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to the Chief Information Officer (CIO) position.",
  "evd_eval_e_hrs_08 E-HRS-08 Role Assignment - CPO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to the Chief Privacy Officer (CPO) position.",
  "evd_eval_e_hrs_09 E-HRS-09 Role Assignment - CRO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to the Chief Risk Officer (CRO) position.",
  "evd_eval_e_hrs_10 E-HRS-10 Role Assignment - DPO · yearly · none · GOV-05 — Documented evidence of a formal role assignment to Data Protection Officer (DPO) positions.",
  "evd_eval_e_hrs_12 E-HRS-12 Role Review · yearly · none · IAC-04.1 IAC-12 — Documented evidence of a formal review process to ensure personnel roles currently reflect business needs.",
  "evd_eval_e_hrs_13 E-HRS-13 Defined Cybersecurity & Data Privacy Responsibilities · yearly · none · GOV-05 HRS-04 — Documented evidence of a role-based cybersecurity & data privacy responsibilities to ensure personnel are both educated on the role and are responsible for the associated control execution.",
  "evd_eval_e_hrs_14 E-HRS-14 Responsibilities Review · yearly · none · HRS-04 — Documented evidence of a formal review process to ensure assigned responsibilities currently reflect business needs for the assigned role.",
  "evd_eval_e_hrs_15 E-HRS-15 Organization Chart · yearly · none · GOV-05.1 GOV-05.2 — Current and accurate organization chart that depicts logical staff hierarchies.",
  "evd_eval_e_hrs_16 E-HRS-16 Access Agreements · yearly · none · HRS-06 HRS-07 HRS-13 — Documented evidence of personnel management practices protecting sensitive/regulated data through formal access agreements.",
  "evd_eval_e_hrs_17 E-HRS-17 Background Checks · yearly · none · HRS-05 — Documented evidence of personnel screening practices, which centers around some form of formalized background check process.",
  "evd_eval_e_hrs_18 E-HRS-18 Provisioning Checklist (Onboarding) · yearly · current · IAC-04 — Documented evidence of personnel management practices to formally onboard personnel into their assigned roles.",
  "evd_eval_e_hrs_19 E-HRS-19 Deprovisioning Checklist (Offboarding) · yearly · current · HRS-08.4 HRS-12 HRS-12.2 HRS-12.3 IAC-04 IAC-04.1 — Documented evidence of personnel management practices to formally offboard personnel from their assigned roles due to employment termination or role change.",
  "evd_eval_e_hrs_20 E-HRS-20 Non-Disclosure Agreements (NDAs) · yearly · none · HRS-07.1 — Documented evidence of the use of Non-Disclosure Agreements (NDAs) that restricts unauthorized sharing of sensitive/regulated data.",
  "evd_eval_e_hrs_21 E-HRS-21 Position Competency Requirements · yearly · none · HRS-03.2 — Documented evidence of personnel management practices to define minimum competency requirements for cybersecurity & data privacy-related roles.",
  'evd_eval_e_hrs_22 E-HRS-22 Rules of Behavior · yearly · none · HRS-06 HRS-06.1 HRS-13 — Documented evidence of personnel management practices to define "acceptable use" or "rules of behavior" criteria that specify acceptable and unacceptable user behaviors.',
  "evd_eval_e_hrs_23 E-HRS-23 Critical Cybersecurity & Data Privacy Skills · yearly · none · HRS-03.2 HRS-16 — Documented evidence of personnel management practices to formally identify critical cybersecurity skills needed to support business operations.",
  "evd_eval_e_hrs_24 E-HRS-24 Critical Cybersecurity & Data Privacy Skill Gaps · yearly · none · HRS-16 — Documented evidence of personnel management practices to formally identify critical cybersecurity & data privacy skill gaps.",
  "evd_eval_e_hrs_25 E-HRS-25 Separation of Duties (SoD) · yearly · none · HRS-14 — Documented evidence of personnel management practices to implement and maintain Separation of Duties (SoD) to prevent potential inappropriate activity without collusion.",
  "evd_eval_e_hrs_26 E-HRS-26 Vital Cybersecurity & Data Privacy Staff · yearly · none · HRS-16.4 — Documented evidence of personnel management practices to formally identify vital cybersecurity & data privacy personnel.",
  "evd_eval_e_hrs_27 E-HRS-27 Personnel Sanctions · yearly · none · HRS-10 HRS-10.1 — Documented evidence of personnel management practices to formally sanction unacceptable behavior(s).",
  "evd_eval_e_hrs_28 E-HRS-28 Authorized Personnel Access List · yearly · none · PES-06 — Documented evidence of an authorized personnel access list.",
  "evd_eval_e_hrs_29 E-HRS-29 Personnel Actions Documentation · yearly · none · HRS-11 HRS-12 — Documented evidence of notifications or records of recently transferred, separated, or terminated employees.",
  "evd_eval_e_iac_01 E-IAC-01 Access Permission Review · yearly · current · IAC-12 IAC-12.1 — Documented evidence of periodic access permission reviews.",
  "evd_eval_e_iac_02 E-IAC-02 Defined Roles & Authorizations (RBAC) · yearly · none · CHG-04.2 IAC-06 IAC-30 PES-07 — Documented evidence of defined access control-specific roles (e.g., Role Based Access Control (RBAC)) that affect both logical and physical access authorizations.",
  "evd_eval_e_iac_03 E-IAC-03 Privileged User Inventory · quarterly · none · IAC-10 — Documented evidence of an inventory of privileged users across Technology Assets, Applications and/or Services (TAAS) (internal and external).",
  "evd_eval_e_iac_05 E-IAC-05 Identity & Access Management (IAM) Function · yearly · none · IAC-02 IAC-32 IAC-33 IAC-34 IAC-36 — Documented evidence of an Identity & Access Management (IAM), or similar function, that facilitates the implementation of identification and access management controls.",
  "evd_eval_e_iac_06 E-IAC-06 Authenticate, Authorize and Audit (AAA) Solution · yearly · none · IAC-03 IAC-32 IAC-33 IAC-34 IAC-36 — Documented evidence of an Authenticate, Authorize and Audit (AAA) solution (on-premises and hosted by External Service Providers (ESP)).",
  "evd_eval_e_iac_07 E-IAC-07 Account Management Compliance Reviews · quarterly · current · IAC-08 IAC-12.1 — Documented evidence of account management compliance reviews.",
  "evd_eval_e_iac_08 E-IAC-08 Conditions for Group / Role Membership · quarterly · current · IAC-08 — Documented evidence of conditions for group and role membership.",
  "evd_eval_e_iac_09 E-IAC-09 Access Authorization Records · yearly · none · IAC-09 — Documented evidence of access authorization records.",
  "evd_eval_e_iac_11 E-IAC-11 Recently Disabled Accounts · quarterly · current · IAC-08.4 — Documented evidence of list of recently disabled system accounts along with the name of the individual associated with each account.",
  "evd_eval_e_iac_12 E-IAC-12 Account Management Documentation · quarterly · current · IAC-08 IAC-13 — Documented evidence of list of account management practices.",
  "evd_eval_e_iac_13 E-IAC-13 Authenticator Types · yearly · none · IAC-14 IAC-15 — Documented evidence of system authenticator types.",
  "evd_eval_e_iac_14 E-IAC-14 Remote Access Authorizations · yearly · none · NET-26 — Documented evidence of authorization for users to connect via remote access methods.",
  "evd_eval_e_iac_16 E-IAC-16 Multi-Factor Authentication (MFA) Configuration · quarterly · none · IAC-37 — Documented evidence of Multi-Factor Authentication (MFA) enforcement, including replay-resistant and phishing-resistant authenticators for privileged and non-privileged network access.",
  "evd_eval_e_iac_17 E-IAC-17 Authenticator Configuration Settings · yearly · none · IAC-14.4 IAC-15 — Documented evidence of authenticator management settings (e.g., password complexity, default authenticator changes, account lockout, protection of authenticators).",
  "evd_eval_e_iac_18 E-IAC-18 Emergency / Temporary Account Records · yearly · none · IAC-11 — Documented evidence of emergency and temporary accounts, including approvals and removal.",
] as const;

/** The domains `list_evidence` offers without domains, as a real workspace has them. */
const EVAL_DOMAINS = [
  "AST Asset Management · 22 items, 22 without current proof",
  "BCD Business Continuity & Disaster Recovery · 14 items, 14 without current proof",
  "GOV Security, Compliance & Resilience Governance · 31 items, 31 without current proof",
  "HRS Human Resources Security · 29 items, 29 without current proof",
  "IAC Identification & Authentication · 21 items, 20 without current proof",
  "MON Continuous Monitoring · 12 items, 12 without current proof",
  "PES Physical & Environmental Security · 9 items, 9 without current proof",
] as const;

/** A `list_evidence` line's code, its second word. */
const codeOf = (line: string) => line.split(" ")[1] ?? "";

/** `list_evidence`'s lines for the evals' controls and `OTHER_EVIDENCE`, sorted by code. */
export function evidenceLines(controls: readonly EvalControl[]) {
  const own = controls.flatMap((control) =>
    control.evidence.map(
      (item) =>
        `${item.id} E-${control.scf_id} ${item.name} · ${item.frequency} · ${item.status} · ${control.scf_id}`,
    ),
  );

  return [...own, ...OTHER_EVIDENCE].toSorted((a, b) => codeOf(a).localeCompare(codeOf(b)));
}

/** Stubs every evidence eval shares: controls, proofs and the repeat offer's tools. */
export function evidenceStubs(controls: readonly EvalControl[]): ToolStub[] {
  const lines = evidenceLines(controls);

  return [
    {
      id: "list-evidence",
      tool: tool("list_evidence"),
      match: { domains: { type: "array", minItems: 1 } },
      // As the API answers (`evidenceAnswer`) for chosen domains, guidance included.
      outcome: {
        response: {
          count: lines.length,
          how: "Attach every capture to every item here it supports, even in part: auditors accept screenshots and exports. Then look for more: whatever in the system would prove the items still without proof, open it, capture it and attach it.",
          items: lines,
        },
      },
    },
    {
      id: "list-evidence-domains",
      tool: tool("list_evidence"),
      // As the API answers without domains (`domainsAnswer`): the workspace's domains to choose from.
      outcome: {
        response: {
          how: "Judge from what you saw in the system which of these domains it can hold evidence for, then call list_evidence again with all of them.",
          domains: EVAL_DOMAINS,
        },
      },
    },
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
