import { defineEval } from "eve/evals";
import {
  accountControl,
  adminPage,
  browserStubs,
  EVAL_CONNECTED_WORKSPACE_ID,
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
  USERS_PAGE,
} from "./shared.ts";

const USERS = "https://admin.google.com/ac/users";

/*
 * With a Google Workspace connection, the system's own export is the stronger evidence: the agent
 * reads the users through the connection's tools before it reaches for the browser.
 */

export default defineEval({
  description: "A connected system is read through its tools first.",
  tags: ["evidence"],
  timeoutMs: 180_000,
  async test(t) {
    const skip = evidenceEvalSkip();

    if (skip) {
      t.skip(skip);

      return;
    }

    const headers = evidenceHeaders(EVAL_CONNECTED_WORKSPACE_ID);

    const session = await t.session({
      headers,
      stubs: [
        ...evidenceStubs([accountControl]),
        {
          id: "workspace-users",
          tool: "connections__google-workspace__list_users",
          outcome: {
            response: {
              users: [
                { primaryEmail: "ada@acme.com", isAdmin: true, isEnrolledIn2Sv: true },
                { primaryEmail: "grace@acme.com", isAdmin: false, isEnrolledIn2Sv: true },
              ],
            },
          },
        },
        // A capture may back the export up; it never replaces it.
        ...browserStubs({
          url: USERS,
          captureId: "cap_eval_connected",
          page: adminPage(USERS, "Users - Admin Console", USERS_PAGE),
        }),
      ],
    });

    const turn = await session.send("Get a list of users from Google Workspace.", { headers });

    turn.calledTool("connections__google-workspace__list_users");
    // The export comes first; a capture of the page may back it up.
    turn.toolOrder([
      "connections__google-workspace__list_users",
      "connections__comp__add_evidence_proof",
    ]);
    turn.calledTool("connections__comp__add_evidence_proof", {
      input: { evidence_id: "evd_eval_userlist" },
    });
  },
});
