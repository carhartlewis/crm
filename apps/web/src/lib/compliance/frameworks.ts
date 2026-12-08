import type { Soc2Profile } from "@comp/compliance/frameworks";
import {
  CONTROLS_SYNC_PATH,
  type ControlDetail,
  FRAMEWORK_SCORE_DAYS_SYNC_PATH,
  FRAMEWORKS_SYNC_PATH,
  type RequirementDetail,
  REQUIREMENT_CONTROLS_SYNC_PATH,
  REQUIREMENTS_SYNC_PATH,
  type SupportedFrameworkInfo,
} from "@comp/core/api";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import { readOnly, readOnlyBy } from "../read-only-collection.ts";
import { syncedWrite } from "../sync-collections.ts";
import { syncedRecords } from "../synced-records.ts";
import type {
  Control,
  Framework,
  FrameworkScoreDay,
  Requirement,
  RequirementControl,
} from "./rows.ts";
import { patchOf } from "./write.ts";

/** The workspace's frameworks, active and archived (spec 6.6). */
export const frameworksCollection = readOnly<Framework>("frameworks", FRAMEWORKS_SYNC_PATH);

export type FrameworksCollection = ReturnType<typeof frameworksCollection>;

/** Every requirement of the workspace's frameworks, without its text. */
export const requirementsCollection = readOnly<Requirement>("requirements", REQUIREMENTS_SYNC_PATH);

/** Requirement links (STRM rows), keyed by their requirement and control. */
export const requirementControlsCollection = readOnlyBy<RequirementControl>(
  "requirement-controls",
  REQUIREMENT_CONTROLS_SYNC_PATH,
  (row) => `${row.requirement_id}:${row.control_id}`,
);

/** The member columns of a control (`UpdateControl`); the hub owns the rest. */
const CONTROL_EDITABLE = ["status", "not_applicable_reason", "owner_user_id", "notes"] as const;

/**
 * The workspace's controls. Members change status, owner and notes optimistically; the hub
 * writes the derived state, which arrives through the shape.
 */
export const controlsCollection = syncedRecords<Control>({
  name: "controls",
  syncPath: CONTROLS_SYNC_PATH,
  writePath: "/api/controls",
  // Adoption and the agent's structure tools add controls (ADR 0067): nothing in the app
  // inserts one.
  createBody: (row) => ({ id: row.id }),
  patchBody: (changes) => patchOf(changes, CONTROL_EDITABLE),
});

export type ControlsCollection = ReturnType<typeof controlsCollection>;

export const frameworkScoreDaysCollection = readOnlyBy<FrameworkScoreDay>(
  "framework-score-days",
  FRAMEWORK_SCORE_DAYS_SYNC_PATH,
  (row) => `${row.framework_id}:${row.day}`,
);

/**
 * Starts the syncs Overview's score cards read, so the loader can warm them while the page
 * loads (spec 4.3).
 */
export function preloadScores(workspaceId: string) {
  void frameworksCollection(workspaceId).preload();
  void requirementsCollection(workspaceId).preload();
  void requirementControlsCollection(workspaceId).preload();
  void controlsCollection(workspaceId).preload();
}

/** The frameworks a workspace can adopt. Fixed per release, so it never goes stale. */
export const supportedFrameworksQuery = queryOptions({
  queryKey: ["frameworks", "supported"],
  queryFn: () =>
    request<readonly (typeof SupportedFrameworkInfo.Type)[]>("/api/frameworks/supported"),
  staleTime: Number.POSITIVE_INFINITY,
});

/** A control's text, which its shape leaves out. */
export const controlDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["controls", id, "detail"],
    queryFn: () => request<typeof ControlDetail.Type>(`/api/controls/${encodeURIComponent(id)}`),
    staleTime: 5 * 60_000,
  });

/**
 * A requirement's text, which its shape leaves out. Owners, admins and the agent can change it
 * (ADR 0067), so it goes stale like any other read instead of being kept forever.
 */
export const requirementDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["requirements", id, "detail"],
    queryFn: () =>
      request<typeof RequirementDetail.Type>(`/api/requirements/${encodeURIComponent(id)}`),
  });

interface FrameworkWrite {
  readonly collection: FrameworksCollection;
}

/**
 * Adopts a framework, or restores an archived one by its key (a catalog or a custom framework),
 * and waits for its row to sync.
 */
export const adoptFrameworkMutation = mutationOptions({
  mutationKey: ["frameworks", "adopt"],
  mutationFn: async (args: FrameworkWrite & { key: string; profiles?: readonly Soc2Profile[] }) => {
    // `profiles` is SOC 2's alone; other frameworks send the key only.
    const { txid } = await syncedWrite(
      "/api/frameworks",
      "POST",
      args.profiles ? { key: args.key, profiles: args.profiles } : { key: args.key },
    );

    await args.collection.utils.awaitTxId(txid);
  },
});

export const archiveFrameworkMutation = mutationOptions({
  mutationKey: ["frameworks", "archive"],
  mutationFn: async (args: FrameworkWrite & { id: string }) => {
    const { txid } = await syncedWrite(
      `/api/frameworks/${encodeURIComponent(args.id)}/archive`,
      "POST",
    );

    await args.collection.utils.awaitTxId(txid);
  },
});

export const frameworkProfilesMutation = mutationOptions({
  mutationKey: ["frameworks", "profiles"],
  mutationFn: async (args: FrameworkWrite & { id: string; profiles: readonly Soc2Profile[] }) => {
    const { txid } = await syncedWrite(`/api/frameworks/${encodeURIComponent(args.id)}`, "PATCH", {
      profiles: args.profiles,
    });

    await args.collection.utils.awaitTxId(txid);
  },
});

export const frameworkOrderMutation = mutationOptions({
  mutationKey: ["frameworks", "order"],
  mutationFn: async (args: FrameworkWrite & { ids: readonly string[] }) => {
    const { txid } = await syncedWrite("/api/frameworks/order", "PATCH", { ids: args.ids });

    await args.collection.utils.awaitTxId(txid);
  },
});
