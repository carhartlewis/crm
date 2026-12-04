import {
  AGENT_RETURN_TYPES,
  MAX_CODE_BYTES,
  MAX_EDGES,
  MAX_PORTS,
  AUTHORED_STEP_KINDS,
  type TriggerSpec,
} from "@comp/workflows/definition";
import { CUSTOMER_EVENTS, EVENT_LABELS } from "@comp/workflows/events";
import { WHAT_CHANGED_MAX } from "@comp/workflows/rules";
import { SCHEDULE_CADENCES } from "@comp/workflows/schedule";
import { z } from "zod";
import type {
  ApiResult,
  DraftOp,
  Problem,
  Refusal,
  RunView,
  ToolInfo,
  WorkflowApi,
  WorkflowView,
} from "./workflow-api.ts";

/**
 * The editor's tools as plain functions over an injected {@link WorkflowApi} (spec 6), so tests
 * run them against a fake API. The tool files only bind them to the turn's caller. No input here
 * names a workflow: the chat's workflow comes from the API's proxy.
 */

// ---------------------------------------------------------------------------------------------
// Refusals

/** What the model should do after each kind of refusal. */
const NEXT_STEP = new Map([
  [
    "locked",
    "This part of a system check is locked: its built-in step, the step's triggers, its manual input and its name stay as Comp AI ships them. Change nothing there and do not try another way. You can add steps after the built-in step; they read inputs.summary and inputs.event. Tell the member in one sentence what is locked.",
  ],
  [
    "forbidden",
    "You may not make this change. Change nothing and do not try another way. Tell the member in one sentence that they may not change this workflow; for a system workflow, say that only an owner or admin of the workspace can.",
  ],
  ["not_found", "Call get_workflow to see the step keys, then try again with a key that exists."],
  ["invalid", "Nothing was saved. Fix what the problems name, then send the whole call again."],
  [
    "conflict",
    "The draft changed while you worked. Call get_workflow, then make the change again.",
  ],
  [
    "approval_required",
    "Writes cannot be tried from the chat. Write the step from the tool's input schema, then check it with preview_run, which records writes as would-do and makes none.",
  ],
]);

export interface RefusalOutput {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly problems?: readonly Problem[] | undefined;
  readonly next?: string | undefined;
}

export function refusalOutput(refusal: {
  readonly code: Refusal["code"] | (string & {});
  readonly message: string;
  readonly problems?: readonly Problem[] | undefined;
}) {
  return {
    ok: false,
    code: refusal.code,
    message: refusal.message,
    problems: refusal.problems && refusal.problems.length > 0 ? refusal.problems : undefined,
    next: NEXT_STEP.get(refusal.code),
  } satisfies RefusalOutput;
}

const done = <A, B>(result: ApiResult<A>, f: (value: A) => B): B | RefusalOutput =>
  result.ok ? f(result.value) : refusalOutput(result);

// ---------------------------------------------------------------------------------------------
// Shared input pieces (they mirror `@comp/workflows/definition`; the API checks the real schema)

const KEY = /^[a-z][a-z0-9_]{0,59}$/;

export const stepKey = z
  .string()
  .regex(KEY, "A key starts with a letter, then lowercase letters, digits and _.")
  .describe("A step key: lowercase letters, digits and _, starting with a letter.");

const port = z.object({
  name: stepKey.describe("The port name: lowercase letters, digits and _."),
  description: z.string().max(200).describe("What the value is, in a few words."),
});

const grant = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comp"),
    tool: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .describe(
        "A Comp AI tool name from list_tools, without the comp__ prefix, such as get_company.",
      ),
  }),
  z.object({
    kind: z.literal("app"),
    connectionId: z.string().min(1).max(64).describe("The connection ID from list_tools."),
    access: z
      .enum(["read", "write"])
      .describe("read: only the app's read-only tools. write: all of its tools."),
  }),
]);

const agentConfig = z.object({
  skill: z
    .string()
    .min(1)
    .max(100)
    .describe("The skill the agent uses, such as research-company, or a workspace skill."),
  task: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      "What the agent does, in plain language. Refer to inputs as {{inputs.<name>}} and to an each step's batch as {{items}}.",
    ),
  returns: z
    .array(
      z.object({
        name: stepKey,
        type: z.enum(AGENT_RETURN_TYPES),
        description: z.string().max(300),
      }),
    )
    .max(MAX_PORTS)
    .describe("The typed fields the agent hands back. They are the step's outputs."),
  permissionMode: z
    .enum(["auto", "manual"])
    .default("auto")
    .describe("auto: asks only before risky calls. manual: asks before every change."),
  timeout: z.string().optional().describe("Such as 30m or 2h; at most 2h. Default 30m."),
});

const eachConfig = z.object({
  from: stepKey.describe("The input that holds the array."),
  batch: z.int().min(1).max(25).describe("Items per execution, 1 to 25."),
  maxItems: z.int().min(1).max(5000).describe("Above this many items the step fails at once."),
  failWhen: z
    .enum(["any", "all"])
    .default("all")
    .describe("all: fail only when every item failed. any: fail on the first failed item."),
});

const code = z
  .string()
  .max(MAX_CODE_BYTES)
  .describe(
    "TypeScript that default-exports `async function ({ inputs, comp }: Step)` and returns the outputs.",
  );

/** The fields of a step, each without a default, so a patch changes only what it names. */
const stepFields = {
  name: z.string().min(1).max(120).describe("What the step does, as a short action."),
  label: z.string().max(200).describe("One line: who or what the step touches."),
  kind: z.enum(AUTHORED_STEP_KINDS).describe("A label only. An agent step has the agent kind."),
  inputs: z.array(port).max(MAX_PORTS),
  outputs: z.array(port).max(MAX_PORTS),
  tools: z.array(grant).max(MAX_PORTS).describe("The tools the step's code may call."),
  agent: agentConfig.nullable().describe("Set for an agent step, which has no code."),
  each: eachConfig.nullable().describe("Run the step once per batch of an array input."),
};

const newStep = z.object({
  key: stepKey,
  name: stepFields.name,
  label: stepFields.label.default(""),
  kind: stepFields.kind,
  inputs: stepFields.inputs.default([]),
  outputs: stepFields.outputs.default([]),
  tools: stepFields.tools.default([]),
  code: code.nullable().default(null).describe("The step's code; null for an agent step."),
  agent: stepFields.agent.default(null),
  each: stepFields.each.default(null),
});

const stepPatch = z
  .object({
    name: stepFields.name.optional(),
    label: stepFields.label.optional(),
    kind: stepFields.kind.optional(),
    inputs: stepFields.inputs.optional(),
    outputs: stepFields.outputs.optional(),
    tools: stepFields.tools.optional(),
    agent: stepFields.agent.optional(),
    each: stepFields.each.optional(),
  })
  .describe("Only the fields that change. Code changes go through edit_step_code.");

const edgeSource = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,59}$/)
  .describe("A step key, or trigger for what starts the run.");

// ---------------------------------------------------------------------------------------------
// get_workflow, read_step

export const getWorkflowInput = z.object({});

export async function getWorkflow(api: WorkflowApi) {
  return done(await api.getWorkflow(), (view) => ({ ok: true as const, workflow: view }));
}

export const readStepInput = z.object({ key: stepKey });

export async function readStep(api: WorkflowApi, { key }: z.infer<typeof readStepInput>) {
  return done(await api.readStep(key), (step) => ({
    ok: true as const,
    key: step.key,
    code: step.code,
    node: step.node,
  }));
}

// ---------------------------------------------------------------------------------------------
// edit_workflow

const draftEdit = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add_step"),
    after: z
      .array(edgeSource)
      .max(MAX_PORTS)
      .optional()
      .describe("What the new step waits for: step keys, or trigger."),
    node: newStep,
  }),
  z.object({ op: z.literal("update_step"), key: stepKey, patch: stepPatch }),
  z.object({
    op: z.literal("edit_step_code"),
    key: stepKey,
    code: code.describe("The step's whole new code."),
  }),
  z.object({
    op: z.literal("replace_in_step_code"),
    key: stepKey,
    find: z
      .string()
      .min(1)
      .describe("Text that occurs exactly once in the step's code, copied from read_step."),
    replace: z.string().describe("The text that takes its place."),
  }),
  z.object({ op: z.literal("remove_step"), key: stepKey }),
  z.object({
    op: z.literal("set_edges"),
    edges: z
      .array(z.object({ from: edgeSource, to: stepKey }))
      .max(MAX_EDGES)
      .describe("Every edge of the workflow; this list replaces the old one. to waits for from."),
  }),
]);

export const editWorkflowInput = z.object({
  ops: z
    .array(draftEdit)
    .min(1)
    .max(50)
    .describe("Edits, applied in order and saved together. If one fails, none is saved."),
});

export async function editWorkflow(api: WorkflowApi, input: z.infer<typeof editWorkflowInput>) {
  return saveDraft(api, input.ops);
}

async function saveDraft(api: WorkflowApi, ops: readonly DraftOp[]) {
  return done(await api.editDraft(ops), ({ problems }) => ({
    ok: true as const,
    problems,
    next:
      problems.length > 0
        ? "Saved. The draft has problems that block publishing; fix them before you publish."
        : undefined,
  }));
}

// ---------------------------------------------------------------------------------------------
// rename

export const renameInput = z.object({
  name: z.string().trim().min(1).max(120).describe("The workflow's new name."),
  description: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe("One or two sentences on what it does."),
});

export async function rename(api: WorkflowApi, input: z.infer<typeof renameInput>) {
  return saveDraft(api, [
    {
      op: "rename",
      name: input.name,
      description: input.description,
    },
  ]);
}

// ---------------------------------------------------------------------------------------------
// set_schedule, set_event_trigger, set_manual_input

const timezone = z
  .string()
  .min(1)
  .max(64)
  .describe("An IANA time zone, such as Europe/London or America/New_York.");

const schedule = z.union([
  z.object({
    every: z
      .enum(SCHEDULE_CADENCES)
      .describe("Run once each hour, day or week; the workflow picks its own minute."),
    timezone,
  }),
  z.object({
    cron: z
      .string()
      .min(1)
      .max(100)
      .describe("A five-field cron expression, at most every 15 minutes, such as 0 9 * * 1."),
    timezone,
  }),
]);

export const setScheduleInput = z.object({
  schedule: schedule
    .nullable()
    .describe("The schedule, or null to remove it. It replaces any schedule the draft has."),
  enabled: z.boolean().default(true).describe("false keeps the schedule but turns it off."),
});

/** The draft's triggers from a fresh read, for a change that replaces only one kind. */
async function currentTriggers(api: WorkflowApi) {
  const view = await api.getWorkflow();

  return view.ok ? { ok: true as const, triggers: view.value.definition.triggers } : view;
}

export async function setSchedule(api: WorkflowApi, input: z.infer<typeof setScheduleInput>) {
  const current = await currentTriggers(api);

  if (!current.ok) return refusalOutput(current);

  const kept = current.triggers.filter((trigger) => trigger.type !== "schedule");

  const added: TriggerSpec[] =
    input.schedule === null
      ? []
      : [{ type: "schedule", schedule: input.schedule, enabled: input.enabled }];

  return saveDraft(api, [{ op: "set_triggers", triggers: [...kept, ...added] }]);
}

export const setEventTriggerInput = z.object({
  events: z
    .array(z.enum(CUSTOMER_EVENTS))
    .max(CUSTOMER_EVENTS.length)
    .describe(
      `Every event that should start the workflow; this list replaces the old one, and an empty list removes them. ${CUSTOMER_EVENTS.map((type) => `${type}: ${EVENT_LABELS[type].toLowerCase()}`).join("; ")}.`,
    ),
});

export async function setEventTrigger(
  api: WorkflowApi,
  input: z.infer<typeof setEventTriggerInput>,
) {
  const current = await currentTriggers(api);

  if (!current.ok) return refusalOutput(current);

  const kept = current.triggers.filter((trigger) => trigger.type !== "event");
  const events = [...new Set(input.events)];

  const added = events.map(
    (event): TriggerSpec => ({
      type: "event",
      event,
      enabled:
        current.triggers.find((trigger) => trigger.type === "event" && trigger.event === event)
          ?.enabled ?? true,
    }),
  );

  return saveDraft(api, [{ op: "set_triggers", triggers: [...kept, ...added] }]);
}

export const setManualInputInput = z.object({
  manual: z
    .object({
      input: z
        .array(
          z.object({
            name: stepKey,
            type: z.enum(["string", "number", "boolean"]),
            description: z.string().max(200),
            required: z.boolean().default(true),
          }),
        )
        .max(MAX_PORTS)
        .describe("The fields a manual run asks for. Steps read them as inputs.manual.<name>."),
      subject: z
        .object({
          kind: z.enum(["company", "contact", "deal", "user", "field"]),
          from: stepKey.describe("The input field that holds the subject's ID."),
        })
        .nullable()
        .default(null)
        .describe("The record a manual run is about, so its runs show on that record."),
      dedupe: z
        .boolean()
        .default(false)
        .describe("true: a subject has at most one live run at a time."),
    })
    .nullable()
    .describe("What a manual run takes, or null for none. Anyone can still run it by hand."),
});

export async function setManualInput(api: WorkflowApi, input: z.infer<typeof setManualInputInput>) {
  return saveDraft(api, [{ op: "set_manual", manual: input.manual }]);
}

// ---------------------------------------------------------------------------------------------
// list_tools, try_tool

export const listToolsInput = z.object({
  names: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe(
      "Tool names to show in full, with their input schemas. Leave it out for the short list.",
    ),
});

const shortText = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

function toolEntry(tool: ToolInfo, full: boolean) {
  return {
    name: tool.name,
    kind: tool.kind,
    access: tool.readOnly ? ("read" as const) : ("write" as const),
    connectionId: tool.connectionId,
    app: tool.app,
    description: full ? tool.description : shortText(tool.description, 160),
    inputSchema: full ? tool.inputSchema : undefined,
  };
}

export async function listTools(api: WorkflowApi, input: z.infer<typeof listToolsInput>) {
  return done(await api.listTools(), (tools) => {
    if (input.names === undefined) {
      return { ok: true as const, tools: tools.map((tool) => toolEntry(tool, false)) };
    }

    const wanted = new Set(input.names);
    const found = tools.filter((tool) => wanted.has(tool.name));
    const missing = input.names.filter((name) => !found.some((tool) => tool.name === name));

    return {
      ok: true as const,
      tools: found.map((tool) => toolEntry(tool, true)),
      missing: missing.length > 0 ? missing : undefined,
    };
  });
}

export const tryToolInput = z.object({
  tool: z
    .string()
    .min(1)
    .max(100)
    .describe("The tool name from list_tools (a Comp AI tool without comp__, or an app tool)."),
  connectionId: z.string().min(1).max(64).optional().describe("For an app tool: its connection."),
  input: z.record(z.string(), z.json()).default({}).describe("The tool's input."),
});

export async function tryTool(api: WorkflowApi, input: z.infer<typeof tryToolInput>) {
  const result = await api.tryTool({
    tool: input.tool,
    input: input.input,
    connectionId: input.connectionId,
  });

  if (!result.ok) return refusalOutput(result);

  const tried = result.value;

  return tried.ok
    ? { ok: true as const, output: tried.output }
    : refusalOutput({ code: tried.code, message: tried.message });
}

// ---------------------------------------------------------------------------------------------
// preview_run, get_run

export const previewRunInput = z.object({
  input: z
    .record(z.string(), z.json())
    .optional()
    .describe("The manual input, when the workflow declares one."),
});

export async function previewRun(api: WorkflowApi, input: z.infer<typeof previewRunInput>) {
  return done(await api.preview(input.input), ({ runId }) => ({
    ok: true as const,
    runId,
    next: `The preview started. Call get_run with this runId and waitSeconds 120 to wait for it to finish.`,
  }));
}

export const getRunInput = z.object({
  runId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe(
      "A run of this workflow, such as the one preview_run gave. Leave it out for the latest.",
    ),
  preview: z
    .boolean()
    .optional()
    .describe("Without runId: true reads the latest preview, not the latest run of any kind."),
  waitSeconds: z
    .int()
    .min(0)
    .max(120)
    .optional()
    .describe("Wait up to this many seconds for the run to finish before it answers."),
});

const FINISHED = new Set(["succeeded", "failed", "canceled", "skipped"]);

export async function getRun(api: WorkflowApi, input: z.infer<typeof getRunInput>) {
  return done(await api.getRun(input), (run: RunView) => ({
    ok: true as const,
    run,
    next: FINISHED.has(run.status)
      ? undefined
      : "The run has not finished. Call get_run again with its runId and waitSeconds, at most twice, then tell the member it is still running.",
  }));
}

// ---------------------------------------------------------------------------------------------
// publish_workflow, pause_workflow, resume_workflow

export const publishInput = z.object({
  note: z
    .string()
    .trim()
    .min(1)
    .max(WHAT_CHANGED_MAX)
    .describe("One short sentence on what this version changes, in the member's words."),
});

export async function publish(api: WorkflowApi, input: z.infer<typeof publishInput>) {
  return done(await api.publish(input.note), ({ revision }) => ({
    ok: true as const,
    revision,
  }));
}

export const noInput = z.object({});

export async function pause(api: WorkflowApi) {
  return done(await api.pause(), ({ status }) => ({ ok: true as const, status }));
}

export async function resume(api: WorkflowApi) {
  return done(await api.resume(), ({ status }) => ({ ok: true as const, status }));
}

export type { WorkflowView };
