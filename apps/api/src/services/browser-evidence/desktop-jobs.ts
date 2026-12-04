import type { DesktopCaptureJob, DesktopCaptureResult } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Option, Schema } from "effect";
import type { Pool } from "pg";
import { outcomeOf } from "./browser-runner.ts";
import type { CaptureRunFailure, CaptureRuns, CaptureStore, SigninVault } from "./contracts.ts";

/**
 * Scheduled captures that run in a sign-in owner's desktop app (ADR 0058): for a site that binds
 * its session to the computer that signed in, so Comp AI's own runner can never use it. The
 * browser capture step writes one job per step run; the owner's next device check-in hands the
 * pending ones to the app; the app captures the page in the member's browser partition and posts
 * what it saw. The API judges it with the runner's own rules (`outcomeOf`), stores the capture
 * and wakes the step, which adds the proof as it does for the runner.
 */

export type DesktopJobStatus = "pending" | "done" | "failed";

export interface DesktopJob {
  readonly id: string;
  readonly workspaceId: string;
  readonly signinId: string;
  readonly ownerUserId: string;
  readonly runId: string;
  readonly nodeKey: string;
  readonly url: string;
  readonly expectText: string | null;
  readonly account: string | null;
  readonly fullPage: boolean;
  readonly status: DesktopJobStatus;
  readonly failure: Exclude<CaptureRunFailure, "runner_unavailable"> | null;
  readonly error: string | null;
  readonly captureId: string | null;
}

export type NewDesktopJob = Omit<DesktopJob, "id" | "status" | "failure" | "error" | "captureId">;

export interface DesktopJobStore {
  /** The step run's job, made once: a retry of the step finds the same one. */
  readonly ensure: (job: NewDesktopJob) => Promise<DesktopJob>;
  readonly forStep: (runId: string, nodeKey: string) => Promise<DesktopJob | null>;
  readonly get: (workspaceId: string, id: string) => Promise<DesktopJob | null>;
  /** The member's pending jobs in the workspace, with their sign-ins' sites. */
  readonly pendingFor: (
    workspaceId: string,
    userId: string,
  ) => Promise<readonly (DesktopJob & { readonly sites: readonly string[] })[]>;
  /** Finishes a pending job; false when it was not pending any more. */
  readonly finish: (
    id: string,
    patch: Pick<DesktopJob, "status" | "failure" | "error" | "captureId">,
  ) => Promise<boolean>;
  /** Puts a failed job back in the queue, such as after its sign-in was saved again. */
  readonly retry: (id: string) => Promise<void>;
  /** The member a device's person is; null when the person has no member account. */
  readonly memberOf: (workspaceId: string, personId: string) => Promise<string | null>;
  /** A sign-in's sites. */
  readonly sitesOf: (signinId: string) => Promise<readonly string[]>;
}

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

export function pgDesktopJobs(pool: Pool): DesktopJobStore {
  return {
    ensure: async (job) => {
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
    },
    forStep: async (runId, nodeKey) => {
      const { rows } = await pool.query<JobColumns>(
        `SELECT ${COLUMNS} FROM desktop_capture_job WHERE run_id = $1 AND node_key = $2`,
        [runId, nodeKey],
      );

      return rows[0] ? jobOf(rows[0]) : null;
    },
    get: async (workspaceId, id) => {
      const { rows } = await pool.query<JobColumns>(
        `SELECT ${COLUMNS} FROM desktop_capture_job WHERE workspace_id = $1 AND id = $2`,
        [workspaceId, id],
      );

      return rows[0] ? jobOf(rows[0]) : null;
    },
    pendingFor: async (workspaceId, userId) => {
      const { rows } = await pool.query<JobColumns & { sites: JsonColumn }>(
        `SELECT j.id, j.workspace_id, j.signin_id, j.owner_user_id, j.run_id, j.node_key, j.url,
                j.expect_text, j.account, j.full_page, j.status, j.failure, j.error, j.capture_id,
                s.sites
           FROM desktop_capture_job j
           JOIN browser_signin s ON s.id = j.signin_id
          WHERE j.workspace_id = $1 AND j.owner_user_id = $2 AND j.status = 'pending'
            AND s.status <> 'paused'
          ORDER BY j.created_at
          LIMIT 5`,
        [workspaceId, userId],
      );

      return rows.map((row) =>
        Object.assign(jobOf(row), { sites: Option.getOrElse(decodeSites(row.sites), () => []) }),
      );
    },
    finish: async (id, patch) => {
      const { rowCount } = await pool.query(
        `UPDATE desktop_capture_job
            SET status = $2, failure = $3, error = $4, capture_id = $5, finished_at = now()
          WHERE id = $1 AND status = 'pending'`,
        [id, patch.status, patch.failure, patch.error, patch.captureId],
      );

      return (rowCount ?? 0) > 0;
    },
    retry: async (id) => {
      await pool.query(
        `UPDATE desktop_capture_job
            SET status = 'pending', failure = NULL, error = NULL, finished_at = NULL
          WHERE id = $1 AND status = 'failed'`,
        [id],
      );
    },
    sitesOf: async (signinId) => {
      const { rows } = await pool.query<{ sites: JsonColumn }>(
        "SELECT sites FROM browser_signin WHERE id = $1",
        [signinId],
      );

      return Option.getOrElse(decodeSites(rows[0]?.sites), () => []);
    },
    memberOf: async (workspaceId, personId) => {
      const { rows } = await pool.query<{ user_id: string | null }>(
        "SELECT user_id FROM person WHERE workspace_id = $1 AND id = $2",
        [workspaceId, personId],
      );

      return rows[0]?.user_id ?? null;
    },
  };
}

/** A device as the device token names it. */
export interface CheckedInDevice {
  readonly workspaceId: string;
  readonly personId: string;
}

export class DesktopJobNotFound extends Error {
  override readonly name = "DesktopJobNotFound";
}

const bytesOf = (base64: string) => {
  try {
    return Uint8Array.fromBase64(base64);
  } catch {
    return null;
  }
};

export function makeDesktopCaptures(deps: {
  readonly jobs: DesktopJobStore;
  readonly captures: CaptureStore;
  readonly vault: Pick<SigninVault, "markLost" | "markWorking">;
  readonly runs: Pick<CaptureRuns, "resumeStep">;
}) {
  return {
    /** The pending jobs for a device's member, as the check-in answer carries them. */
    jobsFor: async (device: CheckedInDevice): Promise<readonly DesktopCaptureJob[]> => {
      const userId = await deps.jobs.memberOf(device.workspaceId, device.personId);

      if (!userId) return [];

      return (await deps.jobs.pendingFor(device.workspaceId, userId)).map((job) => ({
        id: job.id,
        url: job.url,
        sites: job.sites,
        expect_text: job.expectText,
        account: job.account,
        full_page: job.fullPage,
      }));
    },

    /**
     * Takes what the app saw for its member's job, judges it, stores the capture or the failure,
     * and wakes the step. A second answer for a finished job changes nothing.
     */
    complete: async (
      device: CheckedInDevice,
      jobId: string,
      result: DesktopCaptureResult,
    ): Promise<DesktopJobStatus> => {
      const userId = await deps.jobs.memberOf(device.workspaceId, device.personId);
      const job = await deps.jobs.get(device.workspaceId, jobId);

      if (!job || !userId || job.ownerUserId !== userId) throw new DesktopJobNotFound();

      if (job.status !== "pending") return job.status;

      const sites = await deps.jobs.sitesOf(job.signinId);

      const png = result.ok ? bytesOf(result.png) : null;

      const outcome = outcomeOf(
        {
          sites,
          fullPage: job.fullPage,
          expectText: job.expectText ?? undefined,
          account: job.account ?? undefined,
        },
        JSON.stringify(
          result.ok
            ? {
                ok: true,
                url: result.url,
                title: result.title,
                capturedAt: result.captured_at,
                viewport: {
                  width: result.viewport.width,
                  height: result.viewport.height,
                  deviceScale: result.viewport.device_scale,
                },
                userAgent: result.user_agent,
                textSha256: result.text_sha256,
                showsExpected: result.shows_expected,
                showsAccount: result.shows_account,
              }
            : result,
        ),
        png,
        null,
      );

      // Signed out on that computer: the sign-in is lost, and the job stays queued, so the next
      // check-in after the person signs in again captures it.
      if (!outcome.ok && outcome.failure === "signin_lost") {
        await deps.vault.markLost(job.workspaceId, job.signinId);

        return "failed";
      }

      let finished: Pick<DesktopJob, "status" | "failure" | "error" | "captureId">;

      if (outcome.ok) {
        const created = await deps.captures.create({
          workspaceId: job.workspaceId,
          evidenceId: null,
          actor: {
            kind: "workflow",
            userId: job.ownerUserId,
            originId: job.runId,
            step: job.nodeKey,
          },
          png: outcome.png,
          facts: outcome.facts,
        });

        finished = { status: "done", failure: null, error: null, captureId: created.id };
      } else {
        finished = {
          status: "failed",
          failure: outcome.failure === "runner_unavailable" ? "page_failed" : outcome.failure,
          error: outcome.message,
          captureId: null,
        };
      }

      if (!(await deps.jobs.finish(job.id, finished))) return job.status;

      // A capture that worked shows the sign-in works again.
      if (finished.status === "done") await deps.vault.markWorking(job.workspaceId, job.signinId);

      await deps.runs.resumeStep(job.runId, job.nodeKey);

      return finished.status;
    },
  };
}

export type DesktopCaptures = ReturnType<typeof makeDesktopCaptures>;
