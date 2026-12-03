import { describe, expect, test } from "bun:test";
import {
  controlsOfFramework,
  frameworksByControl,
  newestReport,
  reportState,
  stateCounts,
} from "./derive.ts";
import type { Framework, Requirement, RequirementControl, VendorDocument } from "./rows.ts";
import { taskSourceLabel } from "./labels.ts";
import { myOpenTasks, newTask } from "./tasks.ts";

const framework = (id: string, sort: number, status = "active"): Framework => ({
  id,
  workspace_id: "ws",
  release_id: "rel",
  key: id,
  fdis: [],
  name: id.toUpperCase(),
  score_unit: "leaf",
  profiles: [],
  status,
  sort,
  adopted_by_id: null,
  adopted_at: "2026-12-01T00:00:00Z",
  archived_at: null,
});

const requirement = (id: string, framework_id: string): Requirement => ({
  id,
  workspace_id: "ws",
  framework_id,
  catalog_id: id,
  code: id,
  name: null,
  parent_code: null,
  sort: 0,
  mapped: true,
  scored: true,
});

const link = (requirement_id: string, control_id: string): RequirementControl => ({
  workspace_id: "ws",
  requirement_id,
  control_id,
  relationship: "intersects_with",
  strength: 5,
});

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
  });
});
