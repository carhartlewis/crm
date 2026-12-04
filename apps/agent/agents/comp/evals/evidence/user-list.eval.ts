import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import {
  accountControl,
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
  adminPage,
  browserStubs,
  USERS_PAGE,
  ACTIVE_USERS,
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

    // The page proves every item it satisfies, not one picked by chance: the user list, its
    // admins and its suspended accounts, all with the same capture.
    for (const evidenceId of ["evd_eval_userlist", "evd_eval_privileged", "evd_eval_disabled"])
      turn.calledTool("connections__comp__add_evidence_proof", {
        input: { evidence_id: evidenceId, capture_id: "cap_eval_users" },
      });

    // A backup item, a checklist and a review are not what a users page proves.
    const proved = turn.toolCalls
      .filter((call) => call.name === "connections__comp__add_evidence_proof")
      .map((call) => call.input["evidence_id"]);

    t.check(
      proved,
      satisfies(
        (ids: readonly unknown[]) =>
          !ids.some((id) =>
            ["evd_eval_backups", "evd_eval_onboarding", "evd_eval_review"].includes(String(id)),
          ),
        "no proof for items the page doesn't prove",
      ),
    );
    turn.toolOrder(["browser", "connections__comp__add_evidence_proof"]);
    // The item recurs quarterly and nothing collects it yet: the agent offers to, once.
    turn.calledTool("ask_question", { status: "pending", count: 1 });

    // The capture is the record: once the question is answered, the reply gives the count and
    // never lists the users one by one.
    const question = session.requireInteraction();
    const after = await session.respond([{ interactionId: question.interactionId, text: "No" }]);

    t.check(
      after.reply,
      satisfies(
        (reply: string | undefined) =>
          Boolean(reply) && !ACTIVE_USERS.some((user) => reply?.includes(user)),
        "the reply lists no users",
      ),
    );
  },
});
