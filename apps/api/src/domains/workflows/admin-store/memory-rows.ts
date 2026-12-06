import type { JsonValue } from "@comp/workflows/json";
import type { StoredTrigger } from "@comp/workflows/presets";
import type { GrantableConnection, MemberRole } from "../workflow-admin-store.ts";

/** A stored trigger row in the memory store, with its next due time. */
export interface MemoryTrigger extends StoredTrigger {
  readonly workflowId: string;
  readonly nextRunAt: Date | null;
}

export interface Checkpoint {
  readonly id: string;
  readonly workflowId: string;
  readonly definition: JsonValue | null;
  readonly label: string;
  readonly seq: number;
}

/** The members, people and connections the memory admin store starts with. */
export interface MemoryAdminSeed {
  readonly members?: readonly (readonly [workspaceId: string, userId: string, role: MemberRole])[];
  readonly users?: readonly (readonly [id: string, name: string, email: string])[];
  /** The workspaces' connections, for the grant check at publish. */
  readonly connections?: readonly (GrantableConnection & { readonly workspaceId: string })[];
}
