import { describe, expect, test } from "bun:test";
import { decodeDefinition, publishProblems } from "./definition.ts";
import {
  materializePlan,
  matchPresetTriggers,
  type PresetIdKind,
  isRetiredPreset,
  presetByKey,
  type PresetWorkflow,
  RETIRED_PRESETS,
  shouldUpdate,
  SYSTEM_PRESETS,
  updatePlan,
  type WorkflowPreset,
} from "./presets.ts";

function ids() {
  let count = 0;

  const prefix: Record<PresetIdKind, string> = {
    workflow: "wfl",
    workflowVersion: "wfv",
    workflowTrigger: "wft",
  };

  return (kind: PresetIdKind) => `${prefix[kind]}_${++count}`;
}

const now = new Date("2026-11-28T10:00:00.000Z");

const deps = () => ({ newId: ids(), now });

const preset = (key: string): WorkflowPreset => {
  const found = presetByKey(key);

  if (!found) throw new Error(`No preset ${key}`);

  return found;
};

describe("SYSTEM_PRESETS", () => {
  test("ships no system workflow: core checks are direct jobs (ADR 0054)", () => {
    expect(SYSTEM_PRESETS).toEqual([]);
  });
});

describe("RETIRED_PRESETS", () => {
  test("holds the research, field and contact sync workflows", () => {
    expect(RETIRED_PRESETS.map((entry) => [entry.key, entry.concurrency])).toEqual([
      ["research-company", 25],
      ["research-contact", 10],
      ["research-deal", 2],
      ["fill-field", 3],
      ["sync-calendar", 2],
      ["sync-connected-mail", 2],
      ["sync-google-mail", 2],
    ]);
  });

  test("presetByKey still finds a retired preset, and only retired keys are retired", () => {
    expect(presetByKey("research-company")?.key).toBe("research-company");
    expect(isRetiredPreset("fill-field")).toBe(true);
    expect(isRetiredPreset("something-else")).toBe(false);
    expect(presetByKey("something-else")).toBeNull();
  });

  test.each(RETIRED_PRESETS.map((entry) => [entry.key, entry] as const))(
    "%s decodes and can publish",
    (_key, entry) => {
      const decoded = decodeDefinition(entry.definition);

      expect(decoded.ok ? [] : decoded.problems).toEqual([]);
      expect(publishProblems(entry.definition)).toEqual([]);
    },
  );

  test("research presets are load → research → announce, started by a created event", () => {
    for (const kind of ["company", "contact", "deal"] as const) {
      const definition = preset(`research-${kind}`).definition;

      expect(definition.nodes.map((node) => node.key)).toEqual(["load", "research", "announce"]);
      expect(definition.triggers).toEqual([
        { type: "event", event: `${kind}.created`, enabled: true },
      ]);

      const research = definition.nodes[1];

      expect(research?.agent?.skill).toBe(`research-${kind}`);
      expect(research?.agent?.permissionMode).toBe("auto");
      expect(research?.agent?.returns.map((field) => field.name)).toEqual(["outcome", "summary"]);
      expect(definition.nodes[2]?.code).toContain(`comp.emit("${kind}.researched"`);
      expect(definition.manual?.subject).toEqual({ kind, from: `${kind}_id` });
    }
  });

  test("fill-field is manual only, with an each agent step in batches of 10", () => {
    const definition = preset("fill-field").definition;

    expect(definition.triggers).toEqual([]);
    expect(definition.manual?.dedupe).toBe(true);
    expect(definition.manual?.subject).toEqual({ kind: "field", from: "field_id" });
    expect(definition.nodes[1]?.each).toEqual({
      from: "record_ids",
      batch: 10,
      maxItems: 2000,
      failWhen: "all",
    });
    expect(definition.nodes[1]?.agent?.skill).toBe("fill-field");
    // Each batch names its records with no answer, for the run's "Not found" group (spec 9.1).
    expect(definition.nodes[1]?.agent?.returns).toContainEqual(
      expect.objectContaining({ name: "not_found", type: "list" }),
    );
    expect(definition.nodes[2]?.code).toContain('comp.emit("field.filled"');
  });

  test("preset code calls only the tools its step is granted", () => {
    for (const entry of RETIRED_PRESETS)
      for (const node of entry.definition.nodes) {
        if (node.code === null) continue;

        const called = [...node.code.matchAll(/comp\.tools\.([a-z_]+)\(/g)].map(
          (match) => match[1] ?? "",
        );

        const granted = node.tools.flatMap((grant) => (grant.kind === "comp" ? [grant.tool] : []));

        for (const tool of called) expect(granted).toContain(tool);
      }
  });
});

describe("materializePlan", () => {
  test("plans the workflow, version 1 and one trigger row per enabled trigger", () => {
    const plan = materializePlan(preset("research-company"), "ws_1", deps());

    expect(plan.workflow).toMatchObject({
      id: "wfl_1",
      workspaceId: "ws_1",
      ownerKind: "system",
      presetKey: "research-company",
      presetVersion: 2,
      customizedAt: null,
      status: "active",
      activeVersionId: "wfv_2",
      concurrency: 25,
    });
    expect(plan.version).toMatchObject({
      id: "wfv_2",
      workflowId: "wfl_1",
      revision: 1,
      source: "preset",
      publishedBy: null,
    });
    expect(plan.triggers).toEqual([
      {
        id: "wft_3",
        workspaceId: "ws_1",
        workflowId: "wfl_1",
        type: "event",
        config: { event: "company.created" },
        enabled: true,
        nextRunAt: null,
      },
    ]);
  });

  test("a manual-only preset gets no trigger rows", () => {
    expect(materializePlan(preset("fill-field"), "ws_1", deps()).triggers).toEqual([]);
  });

  test("a schedule trigger gets its next due time", () => {
    const base = preset("research-company");

    const scheduled: WorkflowPreset = {
      ...base,
      definition: {
        ...base.definition,
        triggers: [
          { type: "schedule", schedule: { cron: "0 9 * * *", timezone: "UTC" }, enabled: true },
        ],
      },
    };

    expect(materializePlan(scheduled, "ws_1", deps()).triggers[0]?.nextRunAt?.toISOString()).toBe(
      "2026-11-29T09:00:00.000Z",
    );
  });
});

describe("shouldUpdate", () => {
  const next: WorkflowPreset = { ...preset("research-company"), version: 2 };

  const workflow: PresetWorkflow = {
    id: "wfl_1",
    workspaceId: "ws_1",
    presetKey: "research-company",
    presetVersion: 1,
    customizedAt: null,
    status: "active",
  };

  test("an unchanged workflow moves to the newer version", () => {
    expect(shouldUpdate(workflow, next)).toBe(true);
    expect(shouldUpdate({ ...workflow, status: "paused" }, next)).toBe(true);
  });

  test("a customized, archived or current workflow stays", () => {
    expect(shouldUpdate({ ...workflow, customizedAt: "2026-11-01T00:00:00Z" }, next)).toBe(false);
    expect(shouldUpdate({ ...workflow, status: "archived" }, next)).toBe(false);
    expect(shouldUpdate({ ...workflow, presetVersion: 2 }, next)).toBe(false);
    expect(shouldUpdate({ ...workflow, presetKey: "research-deal" }, next)).toBe(false);
  });

  test("updatePlan adds the next revision and points the workflow at it", () => {
    const plan = updatePlan(workflow, next, 3, [], deps());

    expect(plan?.version).toMatchObject({ id: "wfv_1", revision: 4, source: "preset" });
    expect(plan?.workflowPatch).toMatchObject({ activeVersionId: "wfv_1", presetVersion: 2 });
    expect(updatePlan({ ...workflow, customizedAt: new Date() }, next, 3, [], deps())).toBeNull();
  });

  test("Reset to default ignores customized_at but never touches an archived workflow", () => {
    const customized = { ...workflow, customizedAt: new Date() };

    expect(updatePlan(customized, next, 3, [], deps(), true)?.version.source).toBe("preset_reset");
    expect(updatePlan({ ...customized, status: "archived" }, next, 3, [], deps(), true)).toBeNull();
  });
});

describe("matchPresetTriggers", () => {
  const target = { id: "wfl_1", workspaceId: "ws_1" };

  test("keeps a matching row, switches others off and adds what is missing", () => {
    const base = preset("research-company");

    const next: WorkflowPreset = {
      ...base,
      definition: {
        ...base.definition,
        triggers: [
          { type: "event", event: "company.created", enabled: true },
          { type: "schedule", schedule: { timezone: "UTC", cron: "0 9 * * 1" }, enabled: true },
        ],
      },
    };

    const sync = matchPresetTriggers(
      [
        { id: "wft_b", type: "event", enabled: true, config: { event: "company.created" } },
        { id: "wft_a", type: "event", enabled: true, config: { event: "company.researched" } },
        // Postgres may keep the keys in another order.
        {
          id: "wft_c",
          type: "schedule",
          enabled: false,
          config: { cron: "0 9 * * 1", timezone: "UTC" },
        },
        { id: "wft_d", type: "webhook", enabled: true, config: {} },
      ],
      next,
      target,
      deps(),
    );

    expect(sync.disable).toEqual(["wft_a"]);
    expect(sync.enable).toEqual([{ id: "wft_c", nextRunAt: new Date("2026-11-30T09:00:00.000Z") }]);
    expect(sync.add).toEqual([]);
  });

  test("a changed trigger is a new row; the old one goes off", () => {
    const sync = matchPresetTriggers(
      [{ id: "wft_old", type: "event", enabled: true, config: { event: "company.researched" } }],
      preset("research-company"),
      target,
      deps(),
    );

    expect(sync.disable).toEqual(["wft_old"]);
    expect(sync.add.map((row) => row.config)).toEqual([{ event: "company.created" }]);
  });

  test("two equal preset triggers keep two rows", () => {
    const base = preset("research-company");

    const twice: WorkflowPreset = {
      ...base,
      definition: {
        ...base.definition,
        triggers: [base.definition.triggers[0], base.definition.triggers[0]].flatMap((trigger) =>
          trigger ? [trigger] : [],
        ),
      },
    };

    const sync = matchPresetTriggers(
      [{ id: "wft_1", type: "event", enabled: true, config: { event: "company.created" } }],
      twice,
      target,
      deps(),
    );

    expect(sync.add).toHaveLength(1);
    expect(sync.disable).toEqual([]);
  });
});
