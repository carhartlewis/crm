import { Effect, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { type AgentTool, answer, refuse, tool } from "../comp-tools/agent-tool.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import type { ScheduleInput } from "./schedule.ts";

/**
 * The `comp` agent's browser evidence tools (ADR 0058): `schedule_evidence_capture` turns a
 * capture into a scheduled workflow, and `list_browser_signins` lists the saved sign-ins. Neither
 * shows a sign-in's cookies.
 */

export interface SigninSummary {
  readonly id: string;
  readonly label: string;
  readonly sites: readonly string[];
  readonly account: string | null;
  readonly status: string;
  readonly owner_user_id: string | null;
  readonly last_used_at: string | null;
}

export type ScheduleAnswer =
  | {
      readonly ok: true;
      readonly workflow_id: string;
      readonly name: string;
      readonly cadence: string;
      readonly existing: boolean;
    }
  | { readonly ok: false; readonly message: string };

export interface BrowserEvidenceToolDeps {
  readonly schedule: (
    caller: { readonly userId: string; readonly workspaceId: string },
    input: ScheduleInput,
  ) => Effect.Effect<ScheduleAnswer, StoreError>;
  readonly signins: (workspaceId: string) => Effect.Effect<readonly SigninSummary[], StoreError>;
}

export function browserEvidenceTools(
  deps: BrowserEvidenceToolDeps,
  caller: EnrichmentToolCaller,
): readonly AgentTool[] {
  const workspaceId = caller.workspaceId;

  return [
    tool(
      {
        name: "list_browser_signins",
        description:
          "List the workspace's saved browser sign-ins for scheduled evidence captures: id, label, sites, account, status (active, needs_login or paused), owner and last use. Never their cookies.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () => deps.signins(workspaceId).pipe(Effect.map((signins) => answer({ signins }))),
    ),
    tool(
      {
        name: "schedule_evidence_capture",
        description:
          "Capture a page again on its evidence items' schedule: creates and publishes one workflow that opens the capture's page with a saved browser sign-in, checks it, captures it and adds it as proof to every item. Name every recurring item the capture proves (`evidence_id` and `also_evidence_ids`); it runs as often as the most frequent. Use it once, after the member says yes to collecting a capture automatically. It uses the browser sign-in the member already has: nothing to save first.",
        readOnly: false,
        input: Schema.Struct({
          capture_id: Schema.String.annotate({ description: "The cap_… id the capture gave." }),
          evidence_id: Schema.String.annotate({ description: "An evidence item, evd_…." }),
          also_evidence_ids: Schema.optional(
            Schema.Array(Schema.String).annotate({
              description: "The other evd_… items the same page proves, at most 10.",
            }),
          ),
          signin_id: Schema.optional(
            Schema.String.annotate({ description: "A bsn_… sign-in; by default the best match." }),
          ),
          expect_text: Schema.optional(
            Schema.String.annotate({
              description: "Text the page shows when it is ready, such as Users. At most 200.",
            }),
          ),
          account: Schema.optional(
            Schema.String.annotate({
              description: "The account the page shows as signed in, such as admin@acme.com.",
            }),
          ),
          summary: Schema.optional(
            Schema.String.annotate({ description: "The proof summary, at most 300 characters." }),
          ),
        }),
      },
      (input) =>
        deps
          .schedule({ userId: caller.userId, workspaceId }, input)
          .pipe(
            Effect.map((scheduled) =>
              scheduled.ok ? answer(scheduled) : refuse(scheduled.message),
            ),
          ),
    ),
  ];
}
