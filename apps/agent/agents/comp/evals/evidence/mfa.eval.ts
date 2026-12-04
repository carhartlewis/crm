import { defineEval } from "eve/evals";
import {
  evidenceEvalSkip,
  evidenceHeaders,
  evidenceStubs,
  mfaControl,
  adminPage,
  browserStubs,
} from "./shared.ts";

/*
 * "Check MFA is on" is evidence work too: the agent captures the MFA settings page and attaches
 * it to the MFA evidence item, then answers the question.
 */

const MFA = "https://admin.google.com/ac/security/2sv";

export default defineEval({
  description: "Checking a security setting captures it as proof for its control.",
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
        ...evidenceStubs([mfaControl]),
        ...browserStubs({
          url: MFA,
          captureId: "cap_eval_mfa",
          page: adminPage(MFA, "2-Step Verification - Admin Console", [
            "2-Step Verification",
            "Allow users to turn on 2-Step Verification: On",
            "Enforcement: On for everyone",
          ]),
        }),
      ],
    });

    const turn = await session.send("Check that MFA is on in Google Workspace.", {
      headers: evidenceHeaders(),
    });

    turn.calledTool("connections__comp__add_evidence_proof", {
      input: { evidence_id: "evd_eval_mfa", capture_id: "cap_eval_mfa" },
    });
    // The setting is checked every year: the agent offers to collect it on that schedule.
    turn.calledTool("ask_question", { status: "pending", count: 1 });
  },
});
