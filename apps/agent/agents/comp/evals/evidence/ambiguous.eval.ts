import { defineEval } from "eve/evals";
import {
  type EvalControl,
  accountControl,
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
  adminPage,
  browserStubs,
  USERS_PAGE,
} from "./shared.ts";

/*
 * Two evidence items match equally: the agent picks one itself and attaches the capture, without
 * asking which (asking about evidence is almost never right).
 */

const USERS = "https://admin.google.com/ac/users";

const reviewControl: EvalControl = {
  id: "ctl_eval_iac17",
  scf_id: "IAC-17",
  name: "Periodic Review of Account Privileges",
  state: "at_risk",
  evidence: [
    {
      id: "evd_eval_review",
      name: "List of user accounts",
      frequency: "quarterly",
      status: "expired",
    },
  ],
};

export default defineEval({
  description: "With two matching evidence items, the agent picks one and attaches.",
  tags: ["evidence", "browser"],
  timeoutMs: 180_000,
  async test(t) {
    const skip = evidenceEvalSkip();

    if (skip) {
      t.skip(skip);

      return;
    }

    const session = await t.session({
      headers: evidenceHeaders(),
      stubs: [
        ...evidenceStubs([accountControl, reviewControl]),
        ...browserStubs({
          url: USERS,
          captureId: "cap_eval_both",
          page: adminPage(USERS, "Users - Admin Console", USERS_PAGE),
        }),
      ],
    });

    const turn = await session.send("Get the user list from Google Workspace for evidence.", {
      headers: evidenceHeaders(),
    });

    turn.calledTool("browser");
    turn.calledTool("connections__comp__add_evidence_proof", {
      input: { capture_id: "cap_eval_both" },
    });
  },
});
