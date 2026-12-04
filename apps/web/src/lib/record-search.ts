import { useLiveQuery } from "@tanstack/react-db";
import { controlsCollection, frameworksCollection } from "./compliance/frameworks.ts";
import { devicesCollection } from "./compliance/devices.ts";
import {
  CONTROL_STATE_LABELS,
  DEVICE_PLATFORM_LABELS,
  labelOf,
  PENTEST_FINDING_STATUS_LABELS,
  PENTEST_RUN_STATUS_LABELS,
  SEVERITY_LABELS,
  TASK_STATUS_LABELS,
} from "./compliance/labels.ts";
import { hostOf, runLabel } from "./compliance/pentest-rules.ts";
import { pentestFindingsCollection, pentestRunsCollection } from "./compliance/pentests.ts";
import { peopleCollection } from "./compliance/people.ts";
import { policiesCollection } from "./compliance/policies.ts";
import { risksCollection } from "./compliance/risks.ts";
import type {
  Control,
  Device,
  Framework,
  PentestFinding,
  PentestRun,
  Person,
  Policy,
  Risk,
  Task,
  Vendor,
} from "./compliance/rows.ts";
import {
  type LinkedRecord,
  personMark,
  type RecordMark,
  taskLinks,
  vendorMark,
} from "./compliance/marks.ts";
import { personImage } from "./compliance/person-image.ts";
import { tasksCollection } from "./compliance/tasks.ts";
import { vendorsCollection } from "./compliance/vendors.ts";
import { deviceEntries, type RecordEntry, type RecordKind } from "./records.ts";
import { useWorkspaceMembers } from "./workspace-directory.ts";

/** A record ⌘K can find; choosing it opens the record's sheet. */
export interface RecordHit {
  readonly kind: RecordKind;
  readonly id: string;
  readonly label: string;
  /**
   * Also searched, not shown: what people type when they look for the record without its name,
   * such as a person's email or a vendor's domain.
   */
  readonly keywords: readonly string[];
  /**
   * The mark its table row leads with: a person's avatar, a vendor's logo (or their initials).
   * Null for kinds that show their tab's icon.
   */
  readonly mark: RecordMark | null;
  /** Records its label names, shown as their chips: a hub task's person or vendor. */
  readonly links: readonly LinkedRecord[];
  /** The sheets choosing it opens, bottom first: usually its own. */
  readonly sheets: readonly RecordEntry[];
}

/** The values that are set, so empty fields add nothing to search. */
const present = (values: readonly (string | null | undefined)[]) =>
  values.flatMap((value) => (value?.trim() ? [value.trim()] : []));

/** A task; the person or vendor its title names (a hub task's source) shows as their chip. */
export function taskHit(task: Task, links: readonly LinkedRecord[] = []): RecordHit {
  return {
    kind: "task",
    id: task.id,
    label: task.title,
    keywords: present([labelOf(TASK_STATUS_LABELS, task.status)]),
    mark: null,
    links,
    sheets: [{ kind: "task", id: task.id, tab: "overview" }],
  };
}

/**
 * A person, found by name or by their email, title or department, shown with their avatar: their
 * member account's picture (`image`), or initials.
 */
export function personHit(person: Person, image: string | null = null): RecordHit {
  return {
    kind: "person",
    id: person.id,
    label: person.name,
    keywords: present([person.email, person.title, person.department]),
    mark: personMark(person, image),
    links: [],
    sheets: [{ kind: "person", id: person.id, tab: "overview" }],
  };
}

export function policyHit(policy: Policy): RecordHit {
  return {
    kind: "policy",
    id: policy.id,
    label: policy.name,
    keywords: present([policy.description]),
    mark: null,
    links: [],
    sheets: [{ kind: "policy", id: policy.id, tab: "overview" }],
  };
}

/** A vendor, found by name or domain, shown with its logo, or initials until it has one. */
export function vendorHit(vendor: Vendor): RecordHit {
  return {
    kind: "vendor",
    id: vendor.id,
    label: vendor.name,
    keywords: present([vendor.domain]),
    mark: vendorMark(vendor),
    links: [],
    sheets: [{ kind: "vendor", id: vendor.id, tab: "overview" }],
  };
}

export function riskHit(risk: Risk): RecordHit {
  return {
    kind: "risk",
    id: risk.id,
    label: risk.title,
    keywords: present([risk.scf_risk_id, risk.category]),
    mark: null,
    links: [],
    sheets: [{ kind: "risk", id: risk.id, tab: "overview" }],
  };
}

export function frameworkHit(framework: Framework): RecordHit {
  return {
    kind: "framework",
    id: framework.id,
    label: framework.name,
    keywords: [],
    mark: null,
    links: [],
    sheets: [{ kind: "framework", id: framework.id, tab: "overview" }],
  };
}

/** A control, found by its SCF id (`IAC-02`) or its name. */
export function controlHit(control: Control): RecordHit {
  return {
    kind: "control",
    id: control.id,
    label: `${control.scf_id} ${control.name}`,
    keywords: present([
      control.scf_id,
      control.scf_id.replace("-", ""),
      labelOf(CONTROL_STATE_LABELS, control.state),
    ]),
    mark: null,
    links: [],
    sheets: [{ kind: "control", id: control.id, tab: "overview" }],
  };
}

/** A pentest run, found by its app or its status, such as "retest app.example.com". */
export function pentestHit(run: PentestRun): RecordHit {
  return {
    kind: "pentest",
    id: run.id,
    label: runLabel(run),
    keywords: present([run.target, labelOf(PENTEST_RUN_STATUS_LABELS, run.status)]),
    mark: null,
    links: [],
    sheets: [{ kind: "pentest", id: run.id, tab: "overview" }],
  };
}

/** A pentest finding, found by its title, CWE, endpoint or app. */
export function pentestFindingHit(finding: PentestFinding): RecordHit {
  return {
    kind: "pentest_finding",
    id: finding.id,
    label: finding.title,
    keywords: present([
      finding.cwe,
      finding.endpoint,
      hostOf(finding.target),
      labelOf(SEVERITY_LABELS, finding.severity),
      labelOf(PENTEST_FINDING_STATUS_LABELS, finding.status),
    ]),
    mark: null,
    links: [],
    sheets: [{ kind: "pentest_finding", id: finding.id, tab: "overview" }],
  };
}

/**
 * A device, found by its name, hostname, serial number or platform, or by its person's name
 * ("ada's macbook" finds Ada's Mac). It opens on its person's Devices tab, the one list of their
 * devices, with its own sheet over it.
 */
export function deviceHit(device: Device, personName: string | null): RecordHit {
  return {
    kind: "device",
    id: device.id,
    label: device.name,
    keywords: present([
      device.hostname,
      device.serial_number,
      device.hardware_model,
      labelOf(DEVICE_PLATFORM_LABELS, device.platform),
      personName,
    ]),
    mark: null,
    links: [],
    sheets: deviceEntries(device),
  };
}

/** The in-scope control whose SCF id is exactly `query` (`iac-02` too), for ⌘K to put first. */
export function controlByScfId<C extends Pick<Control, "scf_id" | "in_scope">>(
  controls: readonly C[],
  query: string,
) {
  const wanted = query.trim().toUpperCase();

  return wanted
    ? controls.find((control) => control.in_scope && control.scf_id === wanted)
    : undefined;
}

/**
 * Records ⌘K offers: active ones, only the controls a framework maps, and enrolled devices. A
 * person's avatar comes from `imageOf` (their member account's picture).
 */
export function recordHits(rows: {
  readonly tasks: readonly Task[];
  readonly people: readonly Person[];
  readonly policies: readonly Policy[];
  readonly vendors: readonly Vendor[];
  readonly risks: readonly Risk[];
  readonly frameworks: readonly Framework[];
  readonly controls: readonly Control[];
  readonly pentestRuns: readonly PentestRun[];
  readonly pentestFindings: readonly PentestFinding[];
  readonly devices: readonly Device[];
  readonly imageOf?: (person: Pick<Person, "user_id">) => string | null;
}): readonly RecordHit[] {
  const imageOf = rows.imageOf ?? (() => null);
  const names = new Map(rows.people.map((person) => [person.id, person.name]));
  const people = new Map(rows.people.map((person) => [person.id, person]));
  const vendors = new Map(rows.vendors.map((vendor) => [vendor.id, vendor]));

  const byKind = {
    task: rows.tasks
      .filter((task) => !task.archived_at)
      .map((task) => taskHit(task, taskLinks(task, people, vendors, imageOf))),
    person: rows.people
      .filter((person) => !person.archived_at)
      .map((person) => personHit(person, imageOf(person))),
    policy: rows.policies.filter((policy) => policy.status !== "archived").map(policyHit),
    vendor: rows.vendors.filter((vendor) => vendor.status !== "archived").map(vendorHit),
    risk: rows.risks.filter((risk) => !risk.archived_at).map(riskHit),
    framework: rows.frameworks
      .filter((framework) => framework.status === "active")
      .map(frameworkHit),
    control: rows.controls.filter((control) => control.in_scope).map(controlHit),
    pentest: rows.pentestRuns.map(pentestHit),
    pentest_finding: rows.pentestFindings.map(pentestFindingHit),
    device: rows.devices
      .filter((device) => device.removed_at === null)
      .map((device) => deviceHit(device, names.get(device.person_id) ?? null)),
  } satisfies { readonly [K in RecordKind]: readonly RecordHit[] };

  return Object.values(byKind).flat();
}

/** A live query's rows, empty until the first arrive. */
const live = <T extends object>(rows: T[] | undefined) => rows ?? [];

/**
 * Every record ⌘K searches, read locally from synced collections (subscribing starts each sync),
 * so typing never waits on the network and a record added anywhere is found at once. A new
 * kind fails type checking in `recordHits` until it has a source.
 */
export function useRecordHits(workspaceId: string) {
  const tasks = live(useLiveQuery((q) => q.from({ row: tasksCollection(workspaceId) })).data);
  const people = live(useLiveQuery((q) => q.from({ row: peopleCollection(workspaceId) })).data);

  const policies = live(useLiveQuery((q) => q.from({ row: policiesCollection(workspaceId) })).data);

  const vendors = live(useLiveQuery((q) => q.from({ row: vendorsCollection(workspaceId) })).data);
  const risks = live(useLiveQuery((q) => q.from({ row: risksCollection(workspaceId) })).data);

  const frameworks = live(
    useLiveQuery((q) => q.from({ row: frameworksCollection(workspaceId) })).data,
  );

  const controls = live(useLiveQuery((q) => q.from({ row: controlsCollection(workspaceId) })).data);

  const pentestRuns = live(
    useLiveQuery((q) => q.from({ row: pentestRunsCollection(workspaceId) })).data,
  );

  const pentestFindings = live(
    useLiveQuery((q) => q.from({ row: pentestFindingsCollection(workspaceId) })).data,
  );

  const devices = live(useLiveQuery((q) => q.from({ row: devicesCollection(workspaceId) })).data);

  // Members are synced too: a person's avatar is their member account's picture.
  const members = new Map(
    useWorkspaceMembers(workspaceId).map((member) => [member.userId, member.user]),
  );

  const memberOf = (userId: string | null) => {
    const user = userId ? members.get(userId) : undefined;

    return user ? { image: user.image ?? null } : null;
  };

  return {
    hits: recordHits({
      tasks,
      people,
      policies,
      vendors,
      risks,
      frameworks,
      controls,
      pentestRuns,
      pentestFindings,
      devices,
      imageOf: (person) => personImage(person, memberOf),
    }),
    controls,
  };
}
