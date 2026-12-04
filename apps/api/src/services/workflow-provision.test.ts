import { describe, expect, test } from "bun:test";
import { createMemoryKv } from "@comp/core/kv";
import { CHECKS, checkDefinition, checkPresetKey } from "@comp/workflows/checks";
import { decodeDefinition, type WorkflowDefinition } from "@comp/workflows/definition";
import { lockedProblems, RETIRED_PRESETS, type WorkflowPreset } from "@comp/workflows/presets";
import { SYSTEM_PRESETS } from "./system-presets.ts";
import { makeProvisioning } from "./workflow-provision.ts";
import { createMemoryWorkflowStore } from "./workflow-store-memory.ts";
import { definitionJson } from "./workflow-store.ts";

/** Provisioning (ADR 0057, spec 10.4): the checks in every workspace, and their updates. */

const WS = "ws_provision";
const OWNER = "u_owner";
const T0 = Date.parse("2026-12-03T10:00:00Z");

function setup(presets: readonly WorkflowPreset[]) {
  const store = createMemoryWorkflowStore({ now: () => T0, members: [`${WS}:${OWNER}`] });
  let ids = 0;

  const make = (list: readonly WorkflowPreset[], retired = RETIRED_PRESETS) =>
    makeProvisioning({
      store: store.store,
      kv: createMemoryKv(),
      newId: (kind) => `${kind}_${(ids += 1)}`,
      now: () => T0,
      log: () => {},
      presets: list,
      retired,
    });

  return { store, provisioning: make(presets), make };
}

/** The evidence check; version 2 listens to one more event. */
const evidence = (version: number): WorkflowPreset => ({
  key: checkPresetKey("evidence"),
  version,
  name: CHECKS.evidence.name,
  description: CHECKS.evidence.description,
  concurrency: 5,
  definition: checkDefinition(
    "evidence",
    version === 1 ? ["control_signal.changed"] : ["control_signal.changed", "control.updated"],
  ),
});

const slackOn = (definition: WorkflowDefinition): WorkflowDefinition => ({
  ...definition,
  nodes: [
    ...definition.nodes,
    {
      key: "post",
      name: "Post to Slack",
      label: "",
      kind: "notify",
      inputs: [{ name: "summary", description: "" }],
      outputs: [],
      tools: [],
      code: "export default async () => ({})",
      agent: null,
      each: null,
    },
  ],
  edges: [...definition.edges, { from: "check", to: "post" }],
});

const decoded = (stored: Parameters<typeof decodeDefinition>[0]) => {
  const result = decodeDefinition(stored);

  if (!result.ok) throw new Error(result.problems[0]?.message);

  return result.definition;
};

describe("provisioning the checks (ADR 0057)", () => {
  test("a new workspace gets every check once, active, with its listener's triggers", async () => {
    const { store, provisioning } = setup(SYSTEM_PRESETS);

    expect(await provisioning.provisionWorkspace(WS)).toBe(SYSTEM_PRESETS.length);
    expect(await provisioning.provisionWorkspace(WS)).toBe(0);

    const workflows = store.workflows();

    expect(workflows.map((row) => row.presetKey).toSorted()).toEqual(
      SYSTEM_PRESETS.map((preset) => preset.key).toSorted(),
    );
    expect(workflows.every((row) => row.ownerKind === "system" && row.status === "active")).toBe(
      true,
    );

    const signals = workflows.find((row) => row.presetKey === "check:signals");

    expect(
      store.triggerRows().filter((row) => row.workflowId === signals?.id && row.enabled),
    ).toHaveLength(35);
  });

  test("a customized check takes the new locked parts and keeps its added steps", async () => {
    const v1 = evidence(1);
    const v2 = evidence(2);
    const { store, provisioning, make } = setup([v1]);

    await provisioning.provisionWorkspace(WS);

    const workflow = store.workflows()[0];

    if (!workflow) throw new Error("no check");

    // An owner published a Slack step after the built-in step.
    const customized = definitionJson(slackOn(v1.definition));

    store.addVersion({
      id: "wfv_custom",
      workspaceId: WS,
      workflowId: workflow.id,
      revision: 2,
      definition: customized,
      source: "member",
      publishedBy: OWNER,
    });
    store.patchWorkflow(workflow.id, {
      activeVersionId: "wfv_custom",
      customizedAt: new Date(T0),
      draftDefinition: customized,
    });

    expect(await make([v2]).provisionAll()).toEqual({ created: 0, updated: 1, archived: 0 });

    const moved = store.workflows()[0];
    const active = store.versions().find((row) => row.id === moved?.activeVersionId);

    if (!moved || !active) throw new Error("not moved");

    const definition = decoded(active.definition);

    expect(moved).toMatchObject({ presetVersion: 2, customizedAt: new Date(T0) });
    expect(active).toMatchObject({ source: "preset", publishedBy: OWNER, revision: 3 });
    expect(definition.nodes.map((node) => node.key)).toEqual(["check", "post"]);
    expect(definition.triggers).toEqual(v2.definition.triggers);
    expect(lockedProblems(definition, v2)).toEqual([]);
    expect(decoded(moved.draftDefinition)).toEqual(definition);
    expect(
      store
        .triggerRows()
        .filter((row) => row.enabled)
        .map((row) => row.config),
    ).toEqual([{ event: "control_signal.changed" }, { event: "control.updated" }]);
  });

  test("a customized preset that is not a check keeps waiting for Reset to default", async () => {
    const research = RETIRED_PRESETS[0];

    if (!research) throw new Error("no preset");

    const { store, make } = setup([]);

    await make([research], []).provisionWorkspace(WS);

    const workflow = store.workflows().find((row) => row.presetKey === research.key);

    if (!workflow) throw new Error("not made");

    store.patchWorkflow(workflow.id, { customizedAt: new Date(T0), status: "active" });

    expect(
      await make([{ ...research, version: research.version + 1 }], []).provisionAll(),
    ).toMatchObject({ updated: 0 });
  });

  test("a check's new name and description reach the workspaces that have it", async () => {
    const { store, make } = setup([]);

    await make([evidence(1)], []).provisionWorkspace(WS);
    await make(
      [{ ...evidence(2), name: "Prove controls", description: "A clearer description." }],
      [],
    ).provisionWorkspace(WS);

    const workflow = await store.store.presetWorkflow(WS, checkPresetKey("evidence"));

    expect(workflow).toMatchObject({
      presetVersion: 2,
      name: "Prove controls",
      description: "A clearer description.",
    });
  });

  test("a later start makes the checks of a workspace whose provision job was lost", async () => {
    const kv = createMemoryKv();
    const preset = evidence(1);
    let ids = 0;

    const start = (store: ReturnType<typeof createMemoryWorkflowStore>) =>
      makeProvisioning({
        store: store.store,
        kv,
        newId: (kind) => `${kind}_${(ids += 1)}`,
        now: () => T0,
        log: () => {},
        presets: [preset],
        retired: [],
      }).provisionAll();

    // The first start sees one workspace and marks the preset version done.
    await start(createMemoryWorkflowStore({ now: () => T0, members: ["ws_a:u_1"] }));

    // ws_b was made since and its `provision` job failed for good (a fresh store, so ws_a has
    // no copy either): the next start makes both although the mark is set, and once only.
    const later = createMemoryWorkflowStore({ now: () => T0, members: ["ws_a:u_1", "ws_b:u_2"] });

    expect(await start(later)).toMatchObject({ created: 2 });
    expect(await later.store.presetWorkflow("ws_b", preset.key)).not.toBeNull();
    expect(await start(later)).toMatchObject({ created: 0 });
  });
});
