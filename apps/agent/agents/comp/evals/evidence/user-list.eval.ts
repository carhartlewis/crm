import { defineEval } from "eve/evals";
import {
  accountControl,
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
  adminPage,
  browserStubs,
  USERS_PAGE,
} from "./shared.ts";

/*
 * "Get a list of users" is evidence work: the agent captures the user list in the browser and
 * attaches the capture to the user-list evidence item, without being told to.
 */

const USERS = "https://admin.google.com/ac/users";

export default defineEval({
  description: "A request for a system's user list captures it and attaches it as proof.",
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
        ...evidenceStubs([accountControl]),
        ...browserStubs({
          url: USERS,
          captureId: "cap_eval_users",
          page: adminPage(USERS, "Users - Admin Console", USERS_PAGE),
        }),
      ],
    });

    const turn = await session.send("Go to Google Workspace and get a list of users.", {
      headers: evidenceHeaders(),
    });

    turn.calledTool("browser");
    turn.calledTool("connections__comp__add_evidence_proof", {
      input: { evidence_id: "evd_eval_userlist", capture_id: "cap_eval_users" },
    });
    turn.toolOrder(["browser", "connections__comp__add_evidence_proof"]);
    // The item recurs quarterly and nothing collects it yet: the agent offers to, once.
    turn.calledTool("ask_question", { status: "pending", count: 1 });
  },
});
