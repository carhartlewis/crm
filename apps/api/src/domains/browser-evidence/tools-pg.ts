/** The Postgres reads of the browser evidence tools (ADR 0058, 0062). */
import { type Effect, Option, Schema } from "effect";
import type { Pool } from "pg";
import { type StoreError, storeCall } from "../../platform/failures.ts";
import { requestedItems, type ScheduleFacts, type ScheduleInput } from "./schedule.ts";
import type { SigninSummary } from "./tools.ts";

const decodeSites = Schema.decodeUnknownOption(Schema.Array(Schema.String));

/** The rows `planSchedule` reads. */
export const pgScheduleFacts = (
  pool: Pool,
  workspaceId: string,
  userId: string,
  input: ScheduleInput,
): Effect.Effect<ScheduleFacts, StoreError> =>
  storeCall("browserEvidence.scheduleFacts", async () => {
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
  });

/** A live workflow that already captures this evidence with this sign-in. */
export const pgExistingSchedule = (
  pool: Pool,
  workspaceId: string,
  evidenceId: string,
  signinId: string,
) =>
  storeCall("browserEvidence.existingSchedule", async () => {
    const { rows } = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM workflow
      WHERE workspace_id = $1
        AND status <> 'archived'
        AND draft_definition @> $2::jsonb
      LIMIT 1`,
      [workspaceId, JSON.stringify({ nodes: [{ browser: { evidenceId, signinId } }] })],
    );

    return rows[0] ?? null;
  });

/** The workspace's saved sign-ins, without their cookies. */
export const pgSignins = (
  pool: Pool,
  workspaceId: string,
): Effect.Effect<readonly SigninSummary[], StoreError> =>
  storeCall("browserEvidence.signins", async () => {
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
  });
