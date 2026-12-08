import { describe, expect, test } from "bun:test";
import {
  BUILTIN_ACTION_PATTERN,
  decodeDefinition,
  publishProblems,
} from "@comp/workflows/definition";
import {
  CHECK_IDS,
  CHECKS,
  checkIdOf,
  checkIdOfAction,
  HUB_CHECK_IDS,
  SCAN_CHECK_ID,
} from "@comp/workflows/checks";
import { lockedProblems } from "@comp/workflows/presets";
import { presetByKey, SYSTEM_PRESETS } from "../workflows/system-presets.ts";
import { CHECK_PRESETS, checkPresets } from "./check-presets.ts";
import { LISTENER_SPECS } from "./listeners/index.ts";

/**
 * Each check preset's version and triggers (ADR 0057). A listener whose events change must raise
 * its version (or the check's revision): this fixture fails until both move together, so every
 * workspace's check moves to the new triggers.
 */
const FIXTURE = {
  "check:people-directory": {
    version: 1,
    triggers: ["member.joined"],
  },
  "check:signals": {
    version: 4,
    triggers: [
      "person.added",
      "person.updated",
      "person_check.decided",
      "person_check.expired",
      "policy.created",
      "policy.published",
      "policy.unpublished",
      "policy.archived",
      "policy.review_due",
      "vendor.created",
      "vendor.updated",
      "vendor.archived",
      "vendor.review_due",
      "vendor_document.analyzed",
      "vendor_document.expiring",
      "vendor_document.expired",
      "risk.created",
      "risk.updated",
      "risk.closed",
      "risk.accepted",
      "risk_acceptance.expired",
      "pentest.finished",
      "device.checked",
      "device.removed",
      "device.stale",
      "vendor_finding.found",
      "vendor_finding.reopened",
      "vendor_finding.fix_verified",
      "vendor_finding.status_changed",
      "vendor_scan.completed",
      "control_link.changed",
      "vendor_requirement.decided",
      "pentest_finding.found",
      "pentest_finding.resolved",
      "pentest_finding.reopened",
      "pentest_finding.status_changed",
    ],
  },
  "check:evidence": {
    version: 1,
    triggers: ["control_signal.changed"],
  },
  "check:control-state": {
    version: 2,
    triggers: [
      "evidence_proof.added",
      "evidence_proof.revoked",
      "evidence.due",
      "control_signal.changed",
      "control_signal.overdue",
      "risk.accepted",
      "risk_acceptance.expired",
      "control.updated",
      "framework.adopted",
      "framework.archived",
      "framework.changed",
    ],
  },
  "check:tasks": {
    version: 8,
    triggers: [
      "control_signal.changed",
      "evidence.due",
      "evidence_proof.added",
      "risk_acceptance.expiring",
      "risk.accepted",
      "risk.closed",
      "control.updated",
      "browser_signin.lost",
      "browser_signin.restored",
      "browser_signin.removed",
      "person.added",
      "person.updated",
      "person_check.decided",
      "person_check.expired",
      "policy.review_due",
      "policy.published",
      "policy.unpublished",
      "policy.archived",
      "policy.drift_detected",
      "policy.drift_resolved",
      "policy.declined",
      "vendor.review_due",
      "vendor.updated",
      "vendor.archived",
      "vendor_document.expiring",
      "vendor_document.expired",
      "vendor_document.analyzed",
      "vendor.connection_lost",
      "vendor.connected",
      "vendor.disconnected",
      "device.checked",
      "device.stale",
      "device.removed",
      "vendor_requirement.decided",
      "control_link.changed",
    ],
  },
  "check:risks": {
    version: 1,
    triggers: ["control_signal.changed", "control_signal.overdue", "control.state_changed"],
  },
  "check:trust-claims": {
    version: 4,
    triggers: [
      "control.state_changed",
      "framework.adopted",
      "framework.archived",
      "framework.reordered",
      "framework.changed",
      "policy.published",
      "policy.unpublished",
      "policy.updated",
      "policy.archived",
      "vendor.created",
      "vendor.updated",
      "vendor.archived",
    ],
  },
  "check:score-history": {
    version: 2,
    triggers: ["workspace.day_closed", "framework.adopted", "framework.changed"],
  },
  "check:policy-drift": {
    version: 3,
    triggers: [
      "vendor.connected",
      "vendor.disconnected",
      "vendor.created",
      "vendor.updated",
      "vendor.archived",
      "policy.published",
      "policy.unpublished",
      "policy.archived",
    ],
  },
  "check:control-link": {
    version: 1,
    triggers: ["vendor_finding.found", "vendor_document.analyzed", "pentest_finding.found"],
  },
  "check:task-words": {
    version: 1,
    triggers: ["task.created", "task.items_changed"],
  },
  "check:vendor-reports": {
    version: 1,
    triggers: ["vendor_document.added"],
  },
  "check:policy-draft": {
    version: 1,
    triggers: ["policy.drift_detected"],
  },
  "check:vendor-scans": { version: 1, triggers: [] },
} satisfies Record<string, { readonly version: number; readonly triggers: readonly string[] }>;

const eventsOf = (key: string): string[] =>
  presetByKey(key)?.definition.triggers.map((trigger) =>
    trigger.type === "event" ? String(trigger.event) : "schedule",
  ) ?? [];

describe("the check presets (ADR 0057)", () => {
  test("are the system presets: one per listener, plus vendor scans", () => {
    expect(SYSTEM_PRESETS).toBe(CHECK_PRESETS);
    expect(CHECK_PRESETS.map((preset) => checkIdOf(preset.key)).toSorted()).toEqual(
      [...CHECK_IDS].toSorted(),
    );
    expect(LISTENER_SPECS.map((spec) => spec.id).toSorted()).toEqual([...HUB_CHECK_IDS].toSorted());
  });

  test("every listener has exactly one preset, whose triggers are its events", () => {
    for (const spec of LISTENER_SPECS) {
      const presets = CHECK_PRESETS.filter((preset) => checkIdOf(preset.key) === spec.id);

      expect(presets).toHaveLength(1);
      expect(eventsOf(`check:${spec.id}`)).toEqual([...new Set(spec.events)]);
      const check = checkIdOf(`check:${spec.id}`);

      expect(check).not.toBeNull();
      expect(presets[0]?.version).toBe(spec.version + CHECKS[check ?? SCAN_CHECK_ID].revision);
    }

    expect(eventsOf(`check:${SCAN_CHECK_ID}`)).toEqual([]);
  });

  test("each built-in action names a registered listener or the scans", () => {
    const listeners = new Set(LISTENER_SPECS.map((spec) => spec.id));

    for (const preset of CHECK_PRESETS) {
      const [node] = preset.definition.nodes;
      const action = node?.builtin?.action ?? "";

      expect(action).toMatch(BUILTIN_ACTION_PATTERN);
      expect(checkIdOfAction(action)).toBe(checkIdOf(preset.key));
      expect(action === "scans:scan" || listeners.has(action.slice("hub:".length))).toBe(true);
    }
  });

  test("each preset decodes, can publish, and keeps its own locked parts", () => {
    for (const preset of CHECK_PRESETS) {
      const decoded = decodeDefinition(preset.definition);

      expect(decoded.ok ? [] : decoded.problems).toEqual([]);
      expect(publishProblems(preset.definition)).toEqual([]);
      expect(lockedProblems(preset.definition, preset)).toEqual([]);
      expect(preset.concurrency).toBe(5);
      expect(preset.name).toBe(CHECKS[checkIdOf(preset.key) ?? SCAN_CHECK_ID].name);
    }
  });

  test("versions and triggers match the fixture: new triggers need a new version", () => {
    expect(
      Object.fromEntries(
        CHECK_PRESETS.map((preset) => [
          preset.key,
          { version: preset.version, triggers: eventsOf(preset.key) },
        ]),
      ),
    ).toEqual(FIXTURE);
  });

  test("a listener without a CHECKS entry gets no preset, which the tests above catch", () => {
    const presets = checkPresets([
      ...LISTENER_SPECS,
      { id: "new-listener", version: 1, events: ["task.created"] },
    ]);

    expect(presets.some((preset) => preset.key === "check:new-listener")).toBe(false);
  });

  test("a raised listener version raises its check's version", () => {
    const raised = checkPresets(
      LISTENER_SPECS.map((spec) =>
        spec.id === "evidence" ? { id: spec.id, version: 2, events: spec.events } : spec,
      ),
    );

    expect(raised.find((preset) => preset.key === "check:evidence")?.version).toBe(
      FIXTURE["check:evidence"].version + 1,
    );
  });
});
