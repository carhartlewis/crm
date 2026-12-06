import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Option, Schema } from "effect";
import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { DesktopJob, DesktopJobStatus, DesktopJobStoreService } from "./desktop-jobs-store.ts";

/** The Postgres adapter of `DesktopJobStore` (ADR 0058, ADR 0062). */

/** A stored failure, when it is one of the step's. */
function failureOf(value: string | null): DesktopJob["failure"] {
  switch (value) {
    case "signin_lost":
    case "recipe_stale":
    case "page_failed":
      return value;
    default:
      return null;
  }
}

const decodeSites = Schema.decodeUnknownOption(Schema.Array(Schema.String));

/** A `jsonb` column as `pg` reads it. */
type JsonColumn =
  | string
  | number
  | boolean
  | null
  | readonly JsonColumn[]
  | { readonly [key: string]: JsonColumn };

type JobColumns = {
  id: string;
  workspace_id: string;
  signin_id: string;
  owner_user_id: string;
  run_id: string;
  node_key: string;
  url: string;
  expect_text: string | null;
  account: string | null;
  full_page: boolean;
  status: string;
  failure: string | null;
  error: string | null;
  capture_id: string | null;
};

const statusOf = (value: string): DesktopJobStatus =>
  value === "done" || value === "failed" ? value : "pending";

function jobOf(row: JobColumns): DesktopJob {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    signinId: row.signin_id,
    ownerUserId: row.owner_user_id,
    runId: row.run_id,
    nodeKey: row.node_key,
    url: row.url,
    expectText: row.expect_text,
    account: row.account,
    fullPage: row.full_page,
    status: statusOf(row.status),
    failure: failureOf(row.failure),
    error: row.error,
    captureId: row.capture_id,
  };
}

const COLUMNS = `id, workspace_id, signin_id, owner_user_id, run_id, node_key, url, expect_text,
  account, full_page, status, failure, error, capture_id`;

export function pgDesktopJobs(pool: Pool): DesktopJobStoreService {
  return {
    ensure: (job) =>
      storeCall("desktopJobs.ensure", async () => {
        await pool.query(
          `INSERT INTO desktop_capture_job
             (id, workspace_id, signin_id, owner_user_id, run_id, node_key, url, expect_text,
              account, full_page)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (run_id, node_key) DO NOTHING`,
          [
            createId(ID_PREFIXES.desktop_capture_job),
            job.workspaceId,
            job.signinId,
            job.ownerUserId,
            job.runId,
            job.nodeKey,
            job.url,
            job.expectText,
            job.account,
            job.fullPage,
          ],
        );

        const { rows } = await pool.query<JobColumns>(
          `SELECT ${COLUMNS} FROM desktop_capture_job WHERE run_id = $1 AND node_key = $2`,
          [job.runId, job.nodeKey],
        );

        const [row] = rows;

        if (!row) throw new Error("The desktop capture job was not written.");

        return jobOf(row);
      }),
    forStep: (runId, nodeKey) =>
      storeCall("desktopJobs.forStep", async () => {
        const { rows } = await pool.query<JobColumns>(
          `SELECT ${COLUMNS} FROM desktop_capture_job WHERE run_id = $1 AND node_key = $2`,
          [runId, nodeKey],
        );

        return rows[0] ? jobOf(rows[0]) : null;
      }),
    get: (workspaceId, id) =>
      storeCall("desktopJobs.get", async () => {
        const { rows } = await pool.query<JobColumns>(
          `SELECT ${COLUMNS} FROM desktop_capture_job WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, id],
        );

        return rows[0] ? jobOf(rows[0]) : null;
      }),
    pendingFor: (workspaceId, userId) =>
      storeCall("desktopJobs.pendingFor", async () => {
        const { rows } = await pool.query<JobColumns & { sites: JsonColumn; label: string }>(
          `SELECT j.id, j.workspace_id, j.signin_id, j.owner_user_id, j.run_id, j.node_key, j.url,
                  j.expect_text, j.account, j.full_page, j.status, j.failure, j.error, j.capture_id,
                  s.sites, s.label
             FROM desktop_capture_job j
             JOIN browser_signin s ON s.id = j.signin_id
            WHERE j.workspace_id = $1 AND j.owner_user_id = $2 AND j.status = 'pending'
              AND s.status <> 'paused'
            ORDER BY j.created_at
            LIMIT 5`,
          [workspaceId, userId],
        );

        return rows.map((row) =>
          Object.assign(jobOf(row), {
            sites: Option.getOrElse(decodeSites(row.sites), () => []),
            label: row.label,
          }),
        );
      }),
    finish: (id, patch) =>
      storeCall("desktopJobs.finish", async () => {
        const { rowCount } = await pool.query(
          `UPDATE desktop_capture_job
              SET status = $2, failure = $3, error = $4, capture_id = $5, finished_at = now()
            WHERE id = $1 AND status = 'pending'`,
          [id, patch.status, patch.failure, patch.error, patch.captureId],
        );

        return (rowCount ?? 0) > 0;
      }),
    retry: (id) =>
      storeCall("desktopJobs.retry", async () => {
        await pool.query(
          `UPDATE desktop_capture_job
              SET status = 'pending', failure = NULL, error = NULL, finished_at = NULL
            WHERE id = $1 AND status = 'failed'`,
          [id],
        );
      }),
    sitesOf: (signinId) =>
      storeCall("desktopJobs.sitesOf", async () => {
        const { rows } = await pool.query<{ sites: JsonColumn }>(
          "SELECT sites FROM browser_signin WHERE id = $1",
          [signinId],
        );

        return Option.getOrElse(decodeSites(rows[0]?.sites), () => []);
      }),
    purposeOf: (runId, nodeKey) =>
      storeCall("desktopJobs.purposeOf", async () => {
        const { rows } = await pool.query<{ summary: string | null }>(
          `SELECT node -> 'browser' ->> 'summary' AS summary
             FROM workflow_run run
             JOIN workflow_version version ON version.id = run.version_id
             CROSS JOIN LATERAL jsonb_array_elements(version.definition -> 'nodes') node
            WHERE run.id = $1 AND node ->> 'key' = $2
            LIMIT 1`,
          [runId, nodeKey],
        );

        return rows[0]?.summary ?? null;
      }),
    memberOf: (workspaceId, personId) =>
      storeCall("desktopJobs.memberOf", async () => {
        const { rows } = await pool.query<{ user_id: string | null }>(
          "SELECT user_id FROM person WHERE workspace_id = $1 AND id = $2",
          [workspaceId, personId],
        );

        return rows[0]?.user_id ?? null;
      }),
  };
}
