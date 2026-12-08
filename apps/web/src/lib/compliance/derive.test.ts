import { describe, expect, test } from "bun:test";
import {
  controlsOfFramework,
  frameworksByControl,
  mappingsOfControl,
  newestReport,
  reportState,
  stateCounts,
} from "./derive.ts";
import type { Framework, Requirement, RequirementControl, VendorDocument } from "./rows.ts";
import { taskSourceLabel } from "./labels.ts";
import {
  listedTasks,
  myOpenTasks,
  newTask,
  recordTaskRows,
  taskFrameworks,
  taskItems,
} from "./tasks.ts";

const framework = (id: string, sort: number, status = "active"): Framework => ({
  id,
  workspace_id: "ws",
  source: "catalog",
  release_id: "rel",
  key: id,
  fdis: [],
  name: id.toUpperCase(),
  description: null,
  score_unit: "leaf",
  profiles: [],
  status,
  sort,
  adopted_by_id: null,
  adopted_at: "2026-12-01T00:00:00Z",
  archived_at: null,
});

const requirement = (
  id: string,
  framework_id: string,
  removed_at: string | null = null,
): Requirement => ({
  id,
  workspace_id: "ws",
  framework_id,
  source: "catalog",
  catalog_id: id,
  code: id,
  name: null,
  parent_code: null,
  sort: 0,
  mapped: true,
  scored: true,
  edited_at: null,
  removed_at,
});

const link = (
  requirement_id: string,
  control_id: string,
  removed_at: string | null = null,
): RequirementControl => ({
  workspace_id: "ws",
  requirement_id,
  control_id,
  relationship: "intersects_with",
  strength: 5,
  source: "catalog",
  edited_at: null,
  removed_at,
});

const REMOVED = "2026-12-07T10:00:00Z";

describe("framework joins", () => {
  const frameworks = [framework("iso", 1), framework("soc2", 0), framework("gdpr", 2, "archived")];

  const requirements = [
    requirement("cc6.1", "soc2"),
    requirement("a.5.15", "iso"),
    requirement("art.32", "gdpr"),
  ];

  const links = [
    link("cc6.1", "iac-02"),
    link("a.5.15", "iac-02"),
    link("art.32", "iac-02"),
    link("a.5.15", "pes-02"),
  ];

  test("a control lists the active frameworks that map it, in their order", () => {
    const byControl = frameworksByControl(frameworks, requirements, links);

    expect(byControl.get("iac-02")?.map((row) => row.id)).toEqual(["soc2", "iso"]);
    expect(byControl.get("pes-02")?.map((row) => row.id)).toEqual(["iso"]);
  });

  test("a framework's controls come through its requirements", () => {
    expect(controlsOfFramework("iso", requirements, links)).toEqual(new Set(["iac-02", "pes-02"]));
  });

  // ADR 0067: a removed requirement or link maps nothing, as the API's readers skip it.
  describe("removed requirements and links", () => {
    const withRemoved = [
      ...requirements,
      requirement("cc9.2", "soc2", REMOVED),
      requirement("nw-1", "custom"),
    ];

    const custom = framework("custom", 3);

    const withRemovedLinks = [
      ...links,
      link("cc6.1", "pes-02", REMOVED),
      link("cc9.2", "gov-02", REMOVED),
      link("nw-1", "custom-1"),
    ];

    test("a control mapped only by removed links has no framework", () => {
      const byControl = frameworksByControl([...frameworks, custom], withRemoved, withRemovedLinks);

      expect(byControl.get("pes-02")?.map((row) => row.id)).toEqual(["iso"]);
      expect(byControl.has("gov-02")).toBe(false);
      expect(byControl.get("custom-1")?.map((row) => row.id)).toEqual(["custom"]);
    });

    test("a framework's controls leave out removed links and requirements", () => {
      expect(controlsOfFramework("soc2", withRemoved, withRemovedLinks)).toEqual(
        new Set(["iac-02"]),
      );
      expect(controlsOfFramework("custom", withRemoved, withRemovedLinks)).toEqual(
        new Set(["custom-1"]),
      );
    });

    test("a control's sheet lists its live mappings of active frameworks only", () => {
      const all = [...frameworks, custom];

      expect(
        mappingsOfControl("iac-02", all, withRemoved, withRemovedLinks).map(
          (row) => `${row.framework.id}:${row.requirement.id}`,
        ),
      ).toEqual(["soc2:cc6.1", "iso:a.5.15"]);
      expect(mappingsOfControl("pes-02", all, withRemoved, withRemovedLinks)).toHaveLength(1);
      expect(mappingsOfControl("gov-02", all, withRemoved, withRemovedLinks)).toEqual([]);
    });
  });

  test("states count in a fixed order, zero included", () => {
    expect([
      ...stateCounts([{ state: "passing" }, { state: "passing" }, { state: "failing" }]),
    ]).toEqual([
      ["passing", 2],
      ["failing", 1],
      ["incomplete", 0],
      ["accepted", 0],
      ["not_applicable", 0],
    ]);
  });
});

const report = (id: string, valid_until: string | null, kind = "soc2_type2"): VendorDocument => ({
  id,
  workspace_id: "ws",
  vendor_id: "vnd",
  kind,
  period_start: null,
  period_end: null,
  valid_until,
  opinion: null,
  exception_count: null,
  status: "analyzed",
  scope_covers_service: null,
  analyzed_at: null,
  created_by_id: null,
  created_at: "2026-01-01T00:00:00Z",
});

describe("vendor reports", () => {
  const now = new Date("2026-12-03T00:00:00Z");

  test("the newest report is the one valid longest; a DPA is not a report", () => {
    const documents = [
      report("old", "2026-06-01T00:00:00Z"),
      report("new", "2027-03-01T00:00:00Z"),
      report("dpa", "2030-01-01T00:00:00Z", "dpa"),
    ];

    expect(newestReport(documents, "vnd")?.id).toBe("new");
    expect(newestReport(documents, "other")).toBeUndefined();
  });

  test("current, expiring within 60 days, expired, or none", () => {
    expect(reportState(report("a", "2027-03-01T00:00:00Z"), now)).toBe("current");
    expect(reportState(report("a", "2027-01-15T00:00:00Z"), now)).toBe("expiring");
    expect(reportState(report("a", "2026-11-01T00:00:00Z"), now)).toBe("expired");
    expect(reportState(undefined, now)).toBe("none");
  });
});

/** A hub task of a kind, with its open records. */
const kindTask = (
  id: string,
  subject_ref: string,
  assignee_user_id: string,
  items: readonly { ref: string; assignee: string; person_id?: string }[],
  status = "open",
) => ({
  ...newTask("ws", "me", { title: id, description: null, assignee_user_id, due_at: null }),
  id,
  producer: "hub:tasks",
  subject_ref,
  status,
  items: items.map((item) => ({
    ref: item.ref,
    title: `Item ${item.ref}`,
    closes_when: "Closes when done.",
    assignee_user_id: item.assignee,
    due_at: null,
    priority: "normal",
    opened_at: "2026-12-01T00:00:00.000Z",
    control_id: null,
    evidence_id: null,
    risk_id: null,
    person_id: item.person_id ?? null,
    vendor_id: null,
    policy_id: null,
  })),
});

describe("tasks", () => {
  test("the Tasks tab counts the viewer's open tasks only", () => {
    const mine = newTask("ws", "me", {
      title: "A",
      description: null,
      assignee_user_id: "me",
      due_at: null,
    });

    const tasks = [
      mine,
      { ...mine, id: "done", status: "done" },
      { ...mine, id: "archived", archived_at: "2026-12-01T00:00:00Z" },
      { ...mine, id: "theirs", assignee_user_id: "them" },
      { ...mine, id: "started", status: "in_progress" },
    ];

    expect(myOpenTasks(tasks, "me")).toBe(2);
  });

  test("a task's source names who opened it", () => {
    expect(taskSourceLabel("member", null)).toBe("Member");
    expect(taskSourceLabel("workflow", null)).toBe("Workflow");
    expect(taskSourceLabel("hub:tasks", "evidence:evd_1")).toBe("Evidence");
    expect(taskSourceLabel("hub:tasks", "person:psn_1:background_check")).toBe("People");
    expect(taskSourceLabel("hub:tasks", "signal:policy:pol_1")).toBe("Policy");
    expect(taskSourceLabel("hub:tasks", "kind:fail_signal:policy")).toBe("Policy");
    expect(taskSourceLabel("hub:tasks", "kind:person_check:departure")).toBe("People");
    expect(taskSourceLabel("hub:tasks", "kind:evidence_due")).toBe("Evidence");
    expect(taskSourceLabel("hub:tasks", "kind:vendor_review")).toBe("Vendor");
  });

  test("a hub task is one task per kind, with its records as items", () => {
    const policies = kindTask("Publish and approve policies", "kind:fail_signal:policy", "me", [
      { ref: "signal:policy:pol_1", assignee: "me" },
      { ref: "signal:policy:pol_2", assignee: "them" },
    ]);

    // A per-record hub task from before ADR 0059 is never listed.
    const old = { ...policies, id: "old", subject_ref: "signal:policy:pol_1", items: [] };
    const tasks = [policies, old];

    expect(listedTasks(tasks).map((task) => task.id)).toEqual(["Publish and approve policies"]);
    expect(taskItems(policies).map((item) => item.ref)).toEqual([
      "signal:policy:pol_1",
      "signal:policy:pol_2",
    ]);
    expect(taskItems({ items: "not items" })).toEqual([]);
  });

  test("a hub task counts for everyone with an open record in it", () => {
    const tasks = [
      kindTask("Run background checks", "kind:person_check:background_check", "boss", [
        { ref: "person_check:psn_1:background_check", assignee: "me" },
      ]),
      kindTask("Done", "kind:evidence_due", "them", [], "done"),
    ];

    expect(myOpenTasks(tasks, "me")).toBe(1);
    expect(myOpenTasks(tasks, "boss")).toBe(1);
    expect(myOpenTasks(tasks, "them")).toBe(0);
  });

  test("a record's Tasks tab shows each open record of a hub task, opening that task", () => {
    const task = kindTask("Run background checks", "kind:person_check:background_check", "me", [
      { ref: "person_check:psn_1:background_check", assignee: "me", person_id: "psn_1" },
      { ref: "person_check:psn_2:background_check", assignee: "me", person_id: "psn_2" },
    ]);

    const rows = recordTaskRows([task, kindTask("Closed", "kind:evidence_due", "me", [], "done")]);

    expect(rows.filter((row) => row.person_id === "psn_1")).toEqual([
      expect.objectContaining({
        key: `${task.id}:person_check:psn_1:background_check`,
        taskId: task.id,
        status: "open",
      }),
    ]);
    expect(rows).toHaveLength(2);
  });

  test("a task's frameworks: the one it links first, then its control's", () => {
    const soc2 = framework("soc2", 0);
    const custom = framework("custom", 1);
    const archived = framework("gdpr", 2, "archived");
    const frameworksById = new Map([soc2, custom, archived].map((row) => [row.id, row]));
    const frameworksOf = new Map([["ctl_iac", [soc2, custom]]]);

    const linked = {
      ...newTask("ws", "me", {
        title: "Write the NW-2 runbook",
        description: null,
        assignee_user_id: null,
        due_at: null,
      }),
      framework_id: "custom",
      requirement_id: "req_nw2",
      control_id: "ctl_iac",
    };

    expect(taskFrameworks(linked, frameworksById, frameworksOf).map((row) => row.id)).toEqual([
      "custom",
      "soc2",
    ]);
    expect(
      taskFrameworks(
        { ...linked, framework_id: "gdpr", control_id: null },
        frameworksById,
        frameworksOf,
      ),
    ).toEqual([]);
    expect(
      taskFrameworks({ ...linked, framework_id: null }, frameworksById, frameworksOf).map(
        (row) => row.id,
      ),
    ).toEqual(["soc2", "custom"]);
  });
});
