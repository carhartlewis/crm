import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { LocalTool } from "@comp/integrations/gateway";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";
import { Effect, Exit, Option, Schema } from "effect";
import type { Pool } from "pg";
import { answer, refuse, tool } from "../comp-tools.ts";
import type { EnrichmentToolCaller } from "../enrichment-tools.ts";
import type { makeWorkflows } from "../Workflows.ts";
import {
  CAPTURE_STEP_KEY,
  planSchedule,
  requestedItems,
  type ScheduleFacts,
  type ScheduleInput,
} from "./schedule.ts";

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
  ) => Promise<ScheduleAnswer>;
  readonly signins: (workspaceId: string) => Promise<readonly SigninSummary[]>;
}

export function browserEvidenceTools(
  deps: BrowserEvidenceToolDeps,
  caller: EnrichmentToolCaller,
): readonly LocalTool[] {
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
      async () => answer({ signins: await deps.signins(workspaceId) }),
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
      async (input) => {
        const scheduled = await deps.schedule({ userId: caller.userId, workspaceId }, input);

        return scheduled.ok ? answer(scheduled) : refuse(scheduled.message);
      },
    ),
  ];
}

const decodeSites = Schema.decodeUnknownOption(Schema.Array(Schema.String));

// ─── Postgres and the Workflows service ──────────────────────────────────────────────────────

/** The rows `planSchedule` reads. */
export async function pgScheduleFacts(
  pool: Pool,
  workspaceId: string,
  userId: string,
  input: ScheduleInput,
): Promise<ScheduleFacts> {
  const [role, capture, evidence, signins] = await Promise.all([
    pool.query<{ role: string }>(
      `SELECT role FROM member WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1`,
      [workspaceId, userId],
    ),
    pool.query<{ url: string; evidence_id: string | null }>(
      `SELECT url, evidence_id FROM evidence_capture WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, input.capture_id],
    ),
    pool.query<{ id: string; name: string; frequency: string }>(
      `SELECT id, name, frequency FROM evidence WHERE workspace_id = $1 AND id = ANY($2)`,
      [workspaceId, requestedItems(input).slice(0, 11)],
    ),
    pool.query<{
      id: string;
      label: string;
      sites: unknown;
      status: string;
      owner_user_id: string | null;
      last_used_at: Date | null;
    }>(
      `SELECT id, label, sites, status, owner_user_id, last_used_at
         FROM browser_signin WHERE workspace_id = $1`,
      [workspaceId],
    ),
  ]);

  const memberRole = role.rows[0]?.role ?? null;

  return {
    role:
      memberRole === null
        ? null
        : memberRole.split(",").includes("owner")
          ? "owner"
          : memberRole.split(",").includes("admin")
            ? "admin"
            : "member",
    capture: capture.rows[0]
      ? { url: capture.rows[0].url, evidenceId: capture.rows[0].evidence_id }
      : null,
    evidence: evidence.rows,
    signins: signins.rows.map((row) => ({
      id: row.id,
      label: row.label,
      sites: Option.getOrElse(decodeSites(row.sites), () => []),
      status: row.status,
      ownerUserId: row.owner_user_id,
      lastUsedAt: row.last_used_at,
    })),
  };
}

/** A live workflow that already captures this evidence with this sign-in. */
export async function pgExistingSchedule(
  pool: Pool,
  workspaceId: string,
  evidenceId: string,
  signinId: string,
) {
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM workflow
      WHERE workspace_id = $1
        AND status <> 'archived'
        AND draft_definition @> $2::jsonb
      LIMIT 1`,
    [workspaceId, JSON.stringify({ nodes: [{ browser: { evidenceId, signinId } }] })],
  );

  return rows[0] ?? null;
}

export async function pgSignins(
  pool: Pool,
  workspaceId: string,
): Promise<readonly SigninSummary[]> {
  const { rows } = await pool.query<{
    id: string;
    label: string;
    sites: unknown;
    account: string | null;
    status: string;
    owner_user_id: string | null;
    last_used_at: Date | null;
  }>(
    `SELECT id, label, sites, account, status, owner_user_id, last_used_at
       FROM browser_signin WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId],
  );

  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    sites: Option.getOrElse(decodeSites(row.sites), () => []),
    account: row.account,
    status: row.status,
    owner_user_id: row.owner_user_id,
    last_used_at: row.last_used_at ? row.last_used_at.toISOString() : null,
  }));
}

const messageOf = <E>(exit: Exit.Exit<unknown, E>, fallback: string) =>
  Option.match(Exit.findErrorOption(exit), {
    onNone: () => fallback,
    onSome: (error) => (error instanceof Error && error.message ? error.message : fallback),
  });

/**
 * `schedule_evidence_capture` over Postgres and the Workflows service: plan, find a live one, or
 * create the draft, write its step and schedule, and publish it as the member.
 */
export function makeSchedule(
  pool: Pool,
  workflows: Pick<ReturnType<typeof makeWorkflows>, "create" | "editDraft" | "publish">,
  /** The caller's own sign-in for a site, run in their desktop app where they signed in. */
  createSignin: (
    caller: { readonly userId: string; readonly workspaceId: string },
    site: string,
    signinUrl: string,
  ) => Promise<string>,
): BrowserEvidenceToolDeps["schedule"] {
  return async (caller, input) => {
    const planned = async () =>
      planSchedule(
        await pgScheduleFacts(pool, caller.workspaceId, caller.userId, input),
        input,
        caller.userId,
      );

    let plan = await planned();

    if (plan.kind === "new_signin") {
      await createSignin(caller, plan.site, plan.signinUrl);
      plan = await planned();
    }

    if (plan.kind === "refused") return { ok: false, message: plan.message };

    if (plan.kind === "new_signin")
      return { ok: false, message: "The browser sign-in could not be made." };

    const existing = await pgExistingSchedule(
      pool,
      caller.workspaceId,
      input.evidence_id,
      plan.signinId,
    );

    if (existing)
      return {
        ok: true,
        workflow_id: existing.id,
        name: existing.name,
        cadence: plan.cadence,
        existing: true,
      };

    // The step as plain JSON, the form a draft operation takes.
    const node: JsonValue = JSON.parse(JSON.stringify(plan.node));

    if (!isJsonObject(node)) return { ok: false, message: "The capture step did not encode." };

    const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };
    const id = createId(ID_PREFIXES.workflow);

    const created = await Effect.runPromiseExit(
      Effect.gen(function* () {
        yield* workflows.create(actor, { id, name: plan.name, description: plan.description });
        yield* workflows.editDraft(actor, id, [
          { op: "add_step", node },
          { op: "set_edges", edges: [{ from: "trigger", to: CAPTURE_STEP_KEY }] },
          {
            op: "set_triggers",
            triggers: [
              { type: "schedule", schedule: { cron: plan.cron, timezone: "UTC" }, enabled: true },
            ],
          },
        ]);
        yield* workflows.publish(actor, id, `Captures the page ${plan.cadence}.`);
      }),
    );

    if (Exit.isFailure(created))
      return {
        ok: false,
        message: messageOf(created, "The scheduled capture could not be created."),
      };

    return { ok: true, workflow_id: id, name: plan.name, cadence: plan.cadence, existing: false };
  };
}
