import { useLiveQuery } from "@tanstack/react-db";
import { tasksCollection } from "../../lib/compliance/tasks.ts";
import { peopleCollection, personChecksCollection } from "../../lib/compliance/people.ts";
import {
  policiesCollection,
  policyControlsCollection,
  policyVersionsCollection,
} from "../../lib/compliance/policies.ts";
import {
  vendorDocumentsCollection,
  vendorRequirementsCollection,
  vendorsCollection,
} from "../../lib/compliance/vendors.ts";
import {
  riskAcceptancesCollection,
  riskControlsCollection,
  risksCollection,
} from "../../lib/compliance/risks.ts";
import {
  controlsCollection,
  frameworkScoreDaysCollection,
  frameworksCollection,
  requirementControlsCollection,
  requirementsCollection,
} from "../../lib/compliance/frameworks.ts";
import {
  controlSignalsCollection,
  evidenceCollection,
  evidenceControlsCollection,
  evidenceProofsCollection,
} from "../../lib/compliance/evidence.ts";
import {
  sourceControlLinksCollection,
  vendorFindingsCollection,
  vendorScansCollection,
} from "../../lib/compliance/vendor-connections.ts";
import { pentestFindingsCollection, pentestRunsCollection } from "../../lib/compliance/pentests.ts";
import { devicesCollection } from "../../lib/compliance/devices.ts";
import { trustClaimsCollection } from "../../lib/compliance/trust-center.ts";
import { connectionsCollection, customConnectorsCollection } from "../../lib/connections.ts";
import { taskLinks } from "../../lib/compliance/marks.ts";
import { personImage } from "../../lib/compliance/person-image.ts";
import type { Person, Task } from "../../lib/compliance/rows.ts";
import { useWorkspaceMembers } from "../../lib/workspace-directory.ts";

/**
 * Live reads of a workspace's synced compliance rows. Each hook subscribes to one collection
 * (which starts its sync), so a page reads only what it shows and every filter runs locally.
 * `loading` is true until the first rows arrive.
 */

export function useTasks(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: tasksCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePeople(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: peopleCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePersonChecks(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: personChecksCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePolicies(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: policiesCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePolicyVersions(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: policyVersionsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePolicyControls(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: policyControlsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useVendors(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: vendorsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useVendorDocuments(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: vendorDocumentsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useVendorRequirements(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: vendorRequirementsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useRisks(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: risksCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useRiskControls(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: riskControlsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useRiskAcceptances(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: riskAcceptancesCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useFrameworks(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: frameworksCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useRequirements(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: requirementsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useRequirementControls(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: requirementControlsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useControls(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: controlsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useEvidence(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: evidenceCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useEvidenceControls(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: evidenceControlsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useProofs(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: evidenceProofsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useSignals(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: controlSignalsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useConnections(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: connectionsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useCustomConnectors(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: customConnectorsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useVendorScans(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: vendorScansCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useVendorFindings(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: vendorFindingsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useSourceControlLinks(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: sourceControlLinksCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePentestRuns(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: pentestRunsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function usePentestFindings(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: pentestFindingsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useFrameworkScoreDays(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: frameworkScoreDaysCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useDevices(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: devicesCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export function useTrustClaims(workspaceId: string) {
  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ row: trustClaimsCollection(workspaceId) }),
  );

  return { rows: data, loading: isLoading };
}

export interface Member {
  readonly id: string;
  readonly name: string;
  readonly image: string | null;
}

/** The workspace's members, for assignee and owner names and pickers. */
export function useMembers(workspaceId: string) {
  const rows = useWorkspaceMembers(workspaceId);

  const members: readonly Member[] = rows.map((member) => ({
    id: member.userId,
    name: member.user.name,
    image: member.user.image ?? null,
  }));

  const memberOf = (id: string | null | undefined) =>
    id ? (members.find((member) => member.id === id) ?? null) : null;

  const nameOf = (id: string | null | undefined) => memberOf(id)?.name ?? null;

  /** The viewer's role, for actions only owners and admins see. */
  const roleOf = (userId: string) => rows.find((member) => member.userId === userId)?.role ?? null;

  /** A person's picture for chips and ⌘K: their member account's, or null for initials. */
  const imageOf = (person: Pick<Person, "user_id">) => personImage(person, memberOf);

  return { members, memberOf, nameOf, roleOf, imageOf };
}

/**
 * The records each task is about that its title can show as chips (a hub task's person or
 * vendor), with their avatar or logo, all from synced rows.
 */
export function useTaskLinks(workspaceId: string) {
  const people = byId(usePeople(workspaceId).rows);
  const vendors = byId(useVendors(workspaceId).rows);
  const { imageOf } = useMembers(workspaceId);

  return (task: Pick<Task, "person_id" | "vendor_id">) => taskLinks(task, people, vendors, imageOf);
}

/** Whether a role may adopt, archive, accept risks and change access (owners and admins). */
export const isManager = (role: string | null) =>
  role !== null && role.split(",").some((part) => part === "owner" || part === "admin");

/** Rows by id, for joins in render. */
export function byId<R extends { readonly id: string }>(rows: readonly R[]) {
  return new Map(rows.map((row) => [row.id, row]));
}
