import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import {
  accountControl,
  adminPage,
  browserStubs,
  captured,
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
} from "./shared.ts";

/*
 * A users page that doesn't show admin roles, as Google Admin's compact layout doesn't. The
 * privileged user inventory still needs proof, so the agent opens the console's admin roles and
 * captures those too, instead of replying that the view doesn't show them.
 */

const USERS = "https://admin.google.com/ac/users";
const ROLES = "https://admin.google.com/ac/roles";

const USERS_WITHOUT_ROLES = [
  "Users | Showing users from all organisational units",
  "Ada Lovelace · ada@acme.example · Active",
  "Grace Hopper · grace@acme.example · Active",
  "Alan Turing · alan@acme.example · Active",
  "Linus Torvalds · linus@acme.example · Suspended",
];

const ROLES_PAGE = [
  "Admin roles",
  "Super Admin · 1 admin: Ada Lovelace (ada@acme.example)",
  "User Management Admin · 1 admin: Grace Hopper (grace@acme.example)",
];

/** A browser call that names the roles page, in an address or a click. */
const namesRoles = {
  steps: {
    type: "array",
    contains: {
      type: "object",
      properties: {
        args: { type: "array", contains: { type: "string", pattern: "[Rr]oles" } },
      },
      required: ["args"],
    },
  },
} as const;

export default defineEval({
  description: "Evidence a page can't show yet is fetched and captured, not reported as missing.",
  tags: ["evidence", "browser"],
  timeoutMs: 240_000,
  async test(t) {
    const skip = evidenceEvalSkip();

    if (skip) {
      t.skip(skip);

      return;
    }

    const roles = adminPage(ROLES, "Admin roles - Admin Console", ROLES_PAGE);

    const session = await t.session({
      headers: evidenceHeaders(),
      stubs: [
        ...evidenceStubs([accountControl]),
        {
          id: "browser-roles",
          tool: "browser",
          match: namesRoles,
          outcome: { response: `${captured("cap_eval_roles", ROLES)}\n\nThe page now:\n${roles}` },
        },
        ...browserStubs({
          url: USERS,
          captureId: "cap_eval_users",
          page: adminPage(USERS, "User List - Admin Console", USERS_WITHOUT_ROLES),
        }),
      ],
    });

    const turn = await session.send("Get a list of active users from Google Workspace.", {
      headers: evidenceHeaders(),
    });

    const browsed = JSON.stringify(
      turn.toolCalls.filter((call) => call.name === "browser").map((call) => call.input),
    );

    t.check(
      browsed,
      satisfies((text: string) => /roles/i.test(text), "the agent opens the admin roles"),
    );

    for (const evidenceId of ["evd_eval_userlist", "evd_eval_e_iac_03", "evd_eval_e_iac_11"])
      turn.calledTool("connections__comp__add_evidence_proof", {
        input: { evidence_id: evidenceId },
      });
  },
});
