import { codeStorage } from "@comp/core/code-storage";
import type { JsonValue } from "@comp/workflows/json";
import type { SuspendedReason, WorkflowStatusValue } from "@comp/workflows/model";
import type { StoredTrigger, TriggerSync } from "@comp/workflows/presets";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";

/**
 * What the `Workflows` service reads and writes for members and the `workflows` agent (spec 6,
 * 8): drafts with their undo checkpoints, publishing, versions, status changes, run details and
 * the editor chat's session. The engine keeps its own store (`workflow-store.ts`); both work on
 * the same tables. Postgres in the API (`workflow-admin-store-pg.ts`), memory in tests. Every
 * write returns the Postgres txid, which the browser awaits in the shapes (ADR 0012). Every call
 * fails with a `StoreError` (ADR 0062).
 */

export type MemberRole = "owner" | "admin" | "member";

export interface AdminWorkflow {
  readonly id: string;
  readonly workspaceId: string;
  readonly ownerKind: "workspace" | "system";
  readonly presetKey: string | null;
  readonly presetVersion: number | null;
  readonly customizedAt: Date | null;
  readonly name: string;
  readonly description: string;
  readonly status: WorkflowStatusValue;
  readonly draftDefinition: JsonValue | null;
  /** Bumped by every draft write (`draft_revision`); publish can refuse a draft that moved on. */
  readonly draftRevision: number;
  readonly activeVersionId: string | null;
  readonly suspendedReason: SuspendedReason | null;
  readonly createdBy: string | null;
}

export interface AdminVersion {
  readonly id: string;
  readonly workflowId: string;
  readonly revision: number;
  readonly definition: JsonValue;
  /** `member`, `preset`, `preset_reset` or `preview`. */
  readonly source: string;
  readonly publishedBy: string | null;
  readonly note: string | null;
  readonly createdAt: Date;
}

export interface AdminRun {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly triggerType: string;
  readonly status: string;
  readonly input: JsonValue | null;
  readonly error: string | null;
  readonly skippedReason: string | null;
  readonly startedBy: string | null;
  readonly subjectKind: string | null;
  readonly subjectId: string | null;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface AdminStep {
  readonly nodeKey: string;
  readonly nodeName: string;
  readonly status: string;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly wouldDo: JsonValue | null;
  readonly log: string | null;
  readonly attempt: number;
  readonly resumeAt: Date | null;
  readonly resumeState: JsonValue | null;
  readonly eveSessionId: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface AdminItem {
  readonly nodeKey: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: string;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface SubjectRun extends AdminRun {
  readonly workflowName: string;
}

/** A new draft: no version, no triggers, status `draft`. */
export interface NewWorkflow {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly description: string;
  readonly draftDefinition: JsonValue;
  readonly createdBy: string;
}

export interface WorkflowPatch {
  readonly name?: string;
  readonly description?: string;
  readonly status?: WorkflowStatusValue;
  /** Resuming clears a suspension and the failure count. */
  readonly clearSuspension?: boolean;
  /**
   * A check's pause or resume (ADR 0057): in the same transaction, the workspace's deliveries of
   * its listener are held (`pending` → `paused`) or let go (`paused` → `pending`, due now,
   * attempts unchanged). Only when the status changed.
   */
  readonly deliveries?: { readonly listener: string; readonly hold: boolean } | null;
}

/** What an edit of the draft decided: the new draft and the checkpoint label, or a refusal. */
export type DraftDecision<E> =
  | {
      readonly ok: true;
      readonly draft: JsonValue;
      readonly label: string;
      readonly rename?: { readonly name: string; readonly description?: string } | null;
    }
  | { readonly ok: false; readonly error: E };

/** What publishing (or Reset to default) writes in one transaction. */
export interface PublishPlan {
  readonly version: {
    readonly id: string;
    readonly definition: JsonValue;
    readonly source: "member" | "preset_reset";
    readonly publishedBy: string | null;
    readonly note: string;
  };
  readonly patch: {
    readonly status: WorkflowStatusValue;
    /** Set for a member's change to a system workflow; null clears it (Reset to default). */
    readonly customizedAt?: Date | null;
    readonly draftDefinition?: JsonValue;
    readonly presetVersion?: number;
    readonly concurrency?: number;
  };
  readonly triggers: TriggerSync;
}

export type Locked<A, E> =
  | { readonly ok: true; readonly value: A; readonly txid: number }
  | { readonly ok: false; readonly error: E };

/** A connection as a step's app grant names it (spec 9.1.4). */
export interface GrantableConnection {
  readonly id: string;
  readonly key: string;
  /** Set for a personal connection, which no step may be granted. */
  readonly userId: string | null;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** What publishing (or Reset to default) decided under the row lock: the plan, or a refusal. */
export type PublishDecision<E> =
  | { readonly ok: true; readonly plan: PublishPlan }
  | { readonly ok: false; readonly error: E };

export interface WorkflowAdminStoreService {
  /** The member's role in the workspace, or null when they are not a member. */
  readonly role: (workspaceId: string, userId: string) => Call<MemberRole | null>;
  /** The workspace's connections, workspace and personal, for the grant check at publish. */
  readonly connections: (workspaceId: string) => Call<readonly GrantableConnection[]>;
  readonly users: (
    ids: readonly string[],
  ) => Call<ReadonlyMap<string, { readonly name: string; readonly email: string }>>;

  readonly workflow: (workspaceId: string, id: string) => Call<AdminWorkflow | null>;
  /** The workspace's system workflow with this preset key, or null. */
  readonly presetWorkflow: (workspaceId: string, presetKey: string) => Call<AdminWorkflow | null>;
  /** False when the id is taken (in any workspace). */
  readonly createWorkflow: (
    row: NewWorkflow,
  ) => Call<{ readonly created: boolean; readonly txid: number }>;
  /** Changes the workflow when its status is one of `from` (any when omitted). */
  readonly updateWorkflow: (
    workspaceId: string,
    id: string,
    patch: WorkflowPatch,
    from?: readonly WorkflowStatusValue[],
  ) => Call<{ readonly changed: boolean; readonly txid: number }>;

  /**
   * Locks the workflow row, asks `decide` for the new draft, then saves it with an undo
   * checkpoint of the draft before (only the newest `keep` are kept). Null when the workflow is
   * not in the workspace.
   */
  readonly editDraft: <E>(
    workspaceId: string,
    id: string,
    checkpoint: { readonly id: string; readonly createdBy: string | null },
    keep: number,
    decide: (workflow: AdminWorkflow) => DraftDecision<E>,
  ) => Call<Locked<null, E> | null>;
  /** Puts back the draft from the newest checkpoint and drops it; null when there is none. */
  readonly undoDraft: (workspaceId: string, id: string) => Call<{ readonly txid: number } | null>;

  /**
   * Locks the workflow row, reads its trigger rows and asks `plan` what to write; inserts the
   * version at the next revision (preview versions count) and applies the patch and the trigger
   * changes. Null when the workflow is not in the workspace.
   */
  readonly publish: <E>(
    workspaceId: string,
    id: string,
    plan: (workflow: AdminWorkflow, triggers: readonly StoredTrigger[]) => PublishDecision<E>,
  ) => Call<Locked<{ readonly revision: number }, E> | null>;

  readonly version: (workflowId: string, versionId: string) => Call<AdminVersion | null>;
  /** Published versions, newest first: never `preview`. */
  readonly versions: (workflowId: string) => Call<readonly AdminVersion[]>;

  readonly run: (workspaceId: string, runId: string) => Call<AdminRun | null>;
  /** The newest run of the workflow: a preview, or a run that is not one. */
  readonly latestRun: (workflowId: string, preview: boolean) => Call<AdminRun | null>;
  readonly steps: (runId: string) => Call<readonly AdminStep[]>;
  readonly items: (runId: string) => Call<readonly AdminItem[]>;
  readonly subjectRuns: (
    workspaceId: string,
    kind: string,
    subjectId: string,
    limit: number,
  ) => Call<readonly SubjectRun[]>;

  /**
   * Derives the synced draft columns (ADR 0042) of rows written before they existed, once; the
   * number of rows derived.
   */
  readonly backfillDraftColumns: () => Call<number>;

  /** The member's editor chat session for the workflow, or null. */
  readonly chatSession: (workflowId: string, userId: string) => Call<string | null>;
  /** Saves it, or answers the session another request saved first. */
  readonly saveChatSession: (row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly workflowId: string;
    readonly userId: string;
    readonly sessionId: string;
  }) => Call<string>;
  /**
   * Moves the member's chat to a new session when it still names `from` (the old one ended);
   * answers the session the chat names afterwards.
   */
  readonly replaceChatSession: (
    workflowId: string,
    userId: string,
    from: string,
    to: string,
  ) => Call<string>;
}

export class WorkflowAdminStore extends Context.Service<
  WorkflowAdminStore,
  WorkflowAdminStoreService
>()("@comp/api/workflows/WorkflowAdminStore") {
  /** The Postgres adapter over the shared pool; drafts are archived to code storage when set. */
  static readonly layer = Layer.effect(
    WorkflowAdminStore,
    Effect.gen(function* () {
      const org = yield* Config.option(Config.String("PIERRE_ORG"));
      const key = yield* Config.option(Config.Redacted("PIERRE_PRIVATE_KEY"));

      const storage = yield* Effect.sync(() =>
        codeStorage(
          Option.getOrUndefined(org),
          Option.getOrUndefined(Option.map(key, (secret) => Redacted.value(secret))),
        ),
      );

      return pgWorkflowAdminStore(yield* Postgres, storage);
    }),
  );
}
