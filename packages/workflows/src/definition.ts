import { Result, Schema, SchemaIssue } from "effect";
import { parseDuration } from "./duration.ts";
import { EventTypeSchema } from "./events.ts";
import { ScheduleConfig } from "./schedule.ts";

/**
 * The workflow definition (spec 4.1): the steps, the edges between them, the triggers and what a
 * manual run takes. It mirrors comp-neo's `workflowDefinition`. Step code is stored as text in
 * the definition, so a version row holds everything a run needs.
 */

/** The most steps in one workflow. */
export const MAX_NODES = 50;

/** The most edges in one workflow. */
export const MAX_EDGES = 200;

/** The most bytes of code in one step. */
export const MAX_CODE_BYTES = 64 * 1024;

/** The most inputs, outputs, grants or return fields of one step. */
export const MAX_PORTS = 20;

/** The most triggers in one workflow without a built-in step. */
export const MAX_TRIGGERS = 20;

/**
 * The most triggers the schema allows: a system check listens to every event of its listener
 * (`signals` has 35, ADR 0057). `definitionProblems` keeps `MAX_TRIGGERS` for every other
 * workflow.
 */
export const MAX_CHECK_TRIGGERS = 64;

/** The longest an agent step may run before the reaper takes it. */
export const MAX_AGENT_TIMEOUT_MS = 2 * 3_600_000;

/** The agent step timeout when the step sets none. */
export const DEFAULT_AGENT_TIMEOUT = "30m";

/** The edge source that stands for what starts the run. No step may use this key. */
export const TRIGGER_KEY = "trigger";

/** A step key, port name or return field: starts with a letter, then lowercase, digits and `_`. */
export const NODE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,59}$/;

/**
 * Inputs that the engine sets on every step, so no port may use these names: `event`, `manual`
 * or `schedule` (what started the run), and `items` and `item_index` (an `each` step's batch).
 * `$resume` can never match the key pattern.
 */
export const RESERVED_INPUTS = ["event", "manual", "schedule", "items", "item_index"] as const;

/** The fields of an `each` step's output (spec 4.4). */
export const EACH_OUTPUTS = ["results", "succeeded", "failed", "total"] as const;

export const NodeKey = Schema.String.check(
  Schema.isPattern(NODE_KEY_PATTERN, {
    message: "Use a key that starts with a letter, then lowercase letters, digits and _.",
  }),
);

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));

const NonEmptyText = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

/** One value a step takes in or hands on. */
export const Port = Schema.Struct({
  name: NodeKey,
  description: Text(200),
});

export type Port = typeof Port.Type;

/** A `comp__<tool>` gateway tool, named without the `comp__` prefix (`get_company`). */
export const CompToolGrant = Schema.Struct({
  kind: Schema.Literal("comp"),
  tool: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/)),
});

/** A connected app (ADR 0013): `read` allows its read-only tools, `write` all of them. */
export const AppToolGrant = Schema.Struct({
  kind: Schema.Literal("app"),
  connectionId: NonEmptyText(64),
  access: Schema.Literals(["read", "write"]),
});

/** What a step's code may call. The gateway refuses every tool outside the grants. */
export const ToolGrant = Schema.Union([CompToolGrant, AppToolGrant]);

export type ToolGrant = typeof ToolGrant.Type;

/** Run the step once per batch of an array input (spec 4.4). */
export const EachConfig = Schema.Struct({
  /** The name of an input that holds an array. */
  from: NodeKey,
  /** Items per execution. */
  batch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 })),
  /** Above this many items, the step fails before any work starts. */
  maxItems: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 })),
  /** `all`: fail only when every item failed. `any`: fail on the first failed item. */
  failWhen: Schema.Literals(["any", "all"]),
});

export type EachConfig = typeof EachConfig.Type;

/** `list` is a list of text values, such as the record IDs a batch could not answer. */
export const AGENT_RETURN_TYPES = ["string", "number", "boolean", "date", "list"] as const;

/** One typed field an agent step returns. */
export const AgentReturn = Schema.Struct({
  name: NodeKey,
  type: Schema.Literals(AGENT_RETURN_TYPES),
  description: Text(300),
});

export type AgentReturn = typeof AgentReturn.Type;

/** The `comp` agent session that an agent step starts (spec 4.3). */
export const AgentStepConfig = Schema.Struct({
  /** research-company, research-contact, … or a workspace skill. */
  skill: NonEmptyText(100),
  /** Plain language, with `{{inputs.<name>}}` and `{{items}}` placeholders. */
  task: NonEmptyText(4000),
  returns: Schema.Array(AgentReturn).check(Schema.isMaxLength(MAX_PORTS)),
  /** Bypass is not allowed in workflows. A preview runs in Plan mode whatever this says. */
  permissionMode: Schema.Literals(["auto", "manual"]),
  /** Such as `30m` or `2h`; at most 2 hours. Default 30 minutes. */
  timeout: Schema.optionalKey(Schema.String),
});

export type AgentStepConfig = typeof AgentStepConfig.Type;

/** The step kinds a member or the agent may write. Labels only, as in comp-neo. */
export const AUTHORED_STEP_KINDS = ["read", "process", "write", "notify", "agent", "wait"] as const;

/**
 * Every step kind. An agent step must also have the `agent` kind, and a built-in step (ADR 0057)
 * the `builtin` kind; only provisioning writes one.
 */
export const STEP_KINDS = [...AUTHORED_STEP_KINDS, "builtin"] as const;

export type StepKind = (typeof STEP_KINDS)[number];

/** The key of a check's built-in step (ADR 0057). */
export const BUILTIN_STEP_KEY = "check";

/** `hub:<listener id>` or `scans:scan`: what a built-in step runs in the API. */
export const BUILTIN_ACTION_PATTERN = /^(hub:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|scans:scan)$/;

/** A locked step that the API runs with the hub's guarantees, never in eve (ADR 0057). */
export const BuiltinStepConfig = Schema.Struct({
  /** `hub:<listener id>` or `scans:scan`. Runs in the API, never in eve. */
  action: Schema.String.check(Schema.isPattern(BUILTIN_ACTION_PATTERN)),
});

export type BuiltinStepConfig = typeof BuiltinStepConfig.Type;

/** Outputs of a browser capture step (ADR 0058). */
export const BROWSER_CAPTURE_OUTPUTS = ["capture_id", "proof_id", "url"] as const;

/**
 * A scheduled evidence capture (ADR 0058): the API's browser runner opens `url` with a saved
 * browser sign-in, checks the page is ready, captures it and attaches it as proof. No model runs,
 * and the runner can only open, wait, scroll and capture.
 */
export const BrowserCaptureConfig = Schema.Struct({
  /** The `browser_signin` (`bsn_…`) whose cookies the runner loads. */
  signinId: NonEmptyText(64),
  /** The evidence item (`evd_…`) the capture is proof for. */
  evidenceId: NonEmptyText(64),
  /** Other evidence items (`evd_…`) the same page proves: each gets the same capture. */
  alsoEvidenceIds: Schema.optionalKey(Schema.Array(NonEmptyText(64)).check(Schema.isMaxLength(10))),
  /** An `https` page on one of the sign-in's sites. */
  url: Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(/^https:\/\/[^\s]+$/, { message: "Use an https address." }),
  ),
  /** Text the page shows when it is ready, such as `Users`. */
  expectText: Schema.optionalKey(NonEmptyText(200)),
  /** The account the page should show as signed in, such as `admin@acme.com`. */
  account: Schema.optionalKey(NonEmptyText(200)),
  /** Capture the whole scroll height. */
  fullPage: Schema.Boolean,
  /** The proof summary, at most 300 characters. */
  summary: NonEmptyText(300),
});

export type BrowserCaptureConfig = typeof BrowserCaptureConfig.Type;

export const WorkflowNode = Schema.Struct({
  key: NodeKey,
  /** What the step does, in the step list. */
  name: NonEmptyText(120),
  /** One line: who or what it touches. */
  label: Text(200),
  kind: Schema.Literals(STEP_KINDS),
  inputs: Schema.Array(Port).check(Schema.isMaxLength(MAX_PORTS)),
  outputs: Schema.Array(Port).check(Schema.isMaxLength(MAX_PORTS)),
  tools: Schema.Array(ToolGrant).check(Schema.isMaxLength(MAX_PORTS)),
  /** A module that default-exports an async function; null for an agent step. */
  code: Schema.NullOr(Schema.String),
  agent: Schema.NullOr(AgentStepConfig),
  each: Schema.NullOr(EachConfig),
  /** Only on a check's built-in step; an optional key, so stored versions still decode. */
  builtin: Schema.optionalKey(BuiltinStepConfig),
  /** Only on a browser capture step (ADR 0058); an optional key, so stored versions decode. */
  browser: Schema.optionalKey(BrowserCaptureConfig),
});

export type WorkflowNode = typeof WorkflowNode.Type;

/** `to` waits for `from`. `from` is a step key or `trigger`. */
export const WorkflowEdge = Schema.Struct({
  from: NodeKey,
  to: NodeKey,
});

export type WorkflowEdge = typeof WorkflowEdge.Type;

/** What starts a run on its own. A manual run is a run type, not a trigger. */
export const TriggerSpec = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("event"),
    event: EventTypeSchema,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("schedule"),
    schedule: ScheduleConfig,
    enabled: Schema.Boolean,
  }),
]);

export type TriggerSpec = typeof TriggerSpec.Type;

/** One field a manual run asks for. */
export const ManualInputField = Schema.Struct({
  name: NodeKey,
  type: Schema.Literals(["string", "number", "boolean"]),
  description: Text(200),
  required: Schema.Boolean,
});

export type ManualInputField = typeof ManualInputField.Type;

/**
 * What a manual run takes (`manualInput`). With `subject`, a run names the subject it is about
 * (`field:<fieldId>`), so its runs show on that subject. With `dedupe`, a subject has at most one
 * live run: a second start returns the run that is already going.
 */
export const ManualConfig = Schema.Struct({
  input: Schema.Array(ManualInputField).check(Schema.isMaxLength(MAX_PORTS)),
  subject: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["company", "contact", "deal", "user", "field"]),
      /** The manual input that holds the subject's ID. */
      from: NodeKey,
    }),
  ),
  dedupe: Schema.Boolean,
});

export type ManualConfig = typeof ManualConfig.Type;

export const WorkflowDefinition = Schema.Struct({
  nodes: Schema.Array(WorkflowNode).check(Schema.isMaxLength(MAX_NODES)),
  edges: Schema.Array(WorkflowEdge).check(Schema.isMaxLength(MAX_EDGES)),
  triggers: Schema.Array(TriggerSpec).check(Schema.isMaxLength(MAX_CHECK_TRIGGERS)),
  /** Null when the workflow declares no manual input. Every published workflow can still run by hand. */
  manual: Schema.NullOr(ManualConfig),
});

export type WorkflowDefinition = typeof WorkflowDefinition.Type;

/** One thing wrong with a definition, in words a member and the agent can act on. */
export interface Problem {
  /** Where it is, such as `nodes[2].code` or `edges[0].to`; empty for the whole definition. */
  readonly path: string;
  readonly message: string;
}

function pathText(path: readonly (PropertyKey | { readonly key: PropertyKey })[]): string {
  return path
    .map((segment, index) => {
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- a Schema issue path holds keys or key segments.
      const part = typeof segment === "object" ? segment.key : segment;

      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- an array index prints as [n].
      return typeof part === "number" ? `[${part}]` : `${index === 0 ? "" : "."}${String(part)}`;
    })
    .join("");
}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const codeBytes = (code: string) => new TextEncoder().encode(code).byteLength;

/**
 * What is wrong with a definition's structure. A draft must always pass these: they are what makes
 * the graph runnable at all. Steps without code and unfed inputs are allowed in a draft;
 * `publishProblems` checks those.
 */
export function definitionProblems(definition: WorkflowDefinition): Problem[] {
  const problems: Problem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const keys = new Set<string>();

  for (const [index, node] of definition.nodes.entries()) {
    const at = `nodes[${index}]`;

    if (node.key === TRIGGER_KEY) add(`${at}.key`, `A step cannot be called ${TRIGGER_KEY}.`);
    else if (keys.has(node.key))
      add(`${at}.key`, `Each step needs its own key. "${node.key}" is used twice.`);

    keys.add(node.key);

    for (const problem of builtinNodeProblems(node)) add(`${at}${problem.path}`, problem.message);

    for (const problem of browserNodeProblems(node)) add(`${at}${problem.path}`, problem.message);

    for (const side of ["inputs", "outputs"] as const) {
      const names = new Set<string>();

      for (const [portIndex, port] of node[side].entries()) {
        if (names.has(port.name))
          add(`${at}.${side}[${portIndex}].name`, `"${port.name}" is listed twice.`);

        names.add(port.name);

        if (side === "inputs" && RESERVED_INPUTS.some((name) => name === port.name))
          add(
            `${at}.inputs[${portIndex}].name`,
            `"${port.name}" is set by the engine. Read it from inputs.${port.name} without a port.`,
          );
      }
    }

    if (node.agent !== null) {
      if (node.kind !== "agent") add(`${at}.kind`, "A step with agent settings is an agent step.");

      if (node.code !== null) add(`${at}.code`, "An agent step has no code.");

      const returned = node.agent.returns.map((field) => field.name);
      const allowed: readonly string[] = node.each === null ? returned : EACH_OUTPUTS;

      for (const [portIndex, port] of node.outputs.entries())
        if (!allowed.includes(port.name))
          add(
            `${at}.outputs[${portIndex}].name`,
            node.each === null
              ? `"${port.name}" is not one of this agent step's returns.`
              : `An each step outputs ${EACH_OUTPUTS.join(", ")}, not "${port.name}".`,
          );

      const timeout = node.agent.timeout;

      if (timeout !== undefined) {
        const ms = parseDuration(timeout);

        if (ms === null) add(`${at}.agent.timeout`, "Write the timeout as 30m or 2h.");
        else if (ms > MAX_AGENT_TIMEOUT_MS)
          add(`${at}.agent.timeout`, "An agent step can run for 2 hours at most.");
      }
    } else {
      if (node.kind === "agent")
        add(`${at}.agent`, "An agent step needs its agent settings: a skill, a task and returns.");

      if (node.each !== null)
        for (const [portIndex, port] of node.outputs.entries())
          if (!EACH_OUTPUTS.some((name) => name === port.name))
            add(
              `${at}.outputs[${portIndex}].name`,
              `An each step outputs ${EACH_OUTPUTS.join(", ")}, not "${port.name}".`,
            );
    }

    if (node.code !== null && codeBytes(node.code) > MAX_CODE_BYTES)
      add(`${at}.code`, `A step's code can be ${MAX_CODE_BYTES / 1024} KB at most.`);

    if (node.each !== null && !node.inputs.some((port) => port.name === node.each?.from))
      add(`${at}.each.from`, `"${node.each.from}" is not an input of this step.`);
  }

  const seen = new Set<string>();

  for (const [index, edge] of definition.edges.entries()) {
    const at = `edges[${index}]`;

    if (edge.from !== TRIGGER_KEY && !keys.has(edge.from))
      add(`${at}.from`, `This edge starts at "${edge.from}", which is not a step.`);

    if (!keys.has(edge.to)) add(`${at}.to`, `This edge ends at "${edge.to}", which is not a step.`);

    if (edge.from === edge.to) add(`${at}.to`, "A step cannot wait for itself.");

    const identity = `${edge.from}>${edge.to}`;

    if (seen.has(identity)) add(at, "Draw each edge once.");

    seen.add(identity);
  }

  for (const problem of builtinGraphProblems(definition)) add(problem.path, problem.message);

  const looped = cycleKeys(definition);

  if (looped.length > 0)
    add(
      "edges",
      `The edges loop back on themselves through ${looped.map((key) => `"${key}"`).join(", ")}.`,
    );

  for (const [index, node] of definition.nodes.entries())
    for (const [portIndex, port] of node.inputs.entries()) {
      const feeders = feedersOf(definition, node.key, port.name);

      if (feeders.length > 1)
        add(
          `nodes[${index}].inputs[${portIndex}]`,
          `More than one step feeds "${port.name}": ${feeders.map((key) => `"${key}"`).join(" and ")}.`,
        );
    }

  if (definition.manual !== null) {
    const names = new Set<string>();

    for (const [index, field] of definition.manual.input.entries()) {
      if (names.has(field.name))
        add(`manual.input[${index}].name`, `"${field.name}" is listed twice.`);

      names.add(field.name);
    }

    const subject = definition.manual.subject;

    if (subject !== null && !names.has(subject.from))
      add("manual.subject.from", `"${subject.from}" is not a manual input.`);
  }

  return problems;
}

/**
 * A browser capture step's own rules (ADR 0058): a read step that the API runs, with no code, no
 * agent, no items, no tools and no inputs, whose outputs are the capture's.
 */
function browserNodeProblems(node: WorkflowNode): Problem[] {
  const problems: Problem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  if (node.browser === undefined) return problems;

  if (node.kind !== "read") add(".kind", "A browser capture step is a read step.");

  if (node.code !== null) add(".code", "A browser capture step has no code.");

  if (node.agent !== null) add(".agent", "A browser capture step has no agent settings.");

  if (node.each !== null) add(".each", "A browser capture step does not run per item.");

  if (node.builtin !== undefined) add(".builtin", "A browser capture step is not built in.");

  if (node.tools.length > 0) add(".tools", "A browser capture step has no tools.");

  if (node.inputs.length > 0) add(".inputs", "A browser capture step takes no inputs.");

  for (const [index, port] of node.outputs.entries())
    if (!BROWSER_CAPTURE_OUTPUTS.some((name) => name === port.name))
      add(
        `.outputs[${index}].name`,
        `A browser capture step outputs ${BROWSER_CAPTURE_OUTPUTS.join(", ")}, not "${port.name}".`,
      );

  return problems;
}

/** A built-in step's own rules (ADR 0057): the right kind, and nothing a step runs in eve. */
function builtinNodeProblems(node: WorkflowNode): Problem[] {
  const problems: Problem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  if (node.builtin === undefined) {
    if (node.kind === "builtin")
      add(".kind", "Only a system check's own step is built in. Pick another kind.");

    return problems;
  }

  if (node.kind !== "builtin") add(".kind", "A built-in step has the builtin kind.");

  if (node.code !== null) add(".code", "A built-in step has no code.");

  if (node.agent !== null) add(".agent", "A built-in step has no agent settings.");

  if (node.each !== null) add(".each", "A built-in step does not run per item.");

  if (node.tools.length > 0) add(".tools", "A built-in step has no tools.");

  if (node.inputs.length > 0) add(".inputs", "A built-in step takes no inputs.");

  return problems;
}

/**
 * Where a built-in step sits (ADR 0057): at most one, first, with its only edge in from
 * `trigger`, and no other step started by the trigger, so every added step runs after it. A
 * workflow without one keeps `MAX_TRIGGERS`.
 */
function builtinGraphProblems(definition: WorkflowDefinition): Problem[] {
  const problems: Problem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const builtins = definition.nodes.filter((node) => node.builtin !== undefined);

  if (builtins.length === 0) {
    if (definition.triggers.length > MAX_TRIGGERS)
      add("triggers", `A workflow can have ${MAX_TRIGGERS} triggers at most.`);

    return problems;
  }

  if (builtins.length > 1) add("nodes", "A workflow has one built-in step at most.");

  const keys = new Set(builtins.map((node) => node.key));

  for (const [index, edge] of definition.edges.entries()) {
    if (keys.has(edge.to) && edge.from !== TRIGGER_KEY)
      add(`edges[${index}]`, "The built-in step runs first: nothing can come before it.");

    if (edge.from === TRIGGER_KEY && !keys.has(edge.to))
      add(`edges[${index}]`, "Added steps run after the built-in step. Draw this edge from it.");
  }

  for (const node of builtins)
    if (!definition.edges.some((edge) => edge.from === TRIGGER_KEY && edge.to === node.key))
      add("edges", "The built-in step starts the run: keep its edge from the trigger.");

  return problems;
}

/** The step keys left in a cycle after Kahn's walk, in definition order. */
function cycleKeys(definition: WorkflowDefinition): string[] {
  const waiting = new Map(definition.nodes.map((node) => [node.key, 0]));

  for (const edge of definition.edges)
    if (waiting.has(edge.to) && waiting.has(edge.from))
      waiting.set(edge.to, (waiting.get(edge.to) ?? 0) + 1);

  const ready = [...waiting].flatMap(([key, count]) => (count === 0 ? [key] : []));
  const done = new Set<string>();

  while (ready.length > 0) {
    const key = ready.shift();

    if (key === undefined) break;

    done.add(key);

    for (const edge of definition.edges)
      if (edge.from === key && waiting.has(edge.to)) {
        const left = (waiting.get(edge.to) ?? 0) - 1;

        waiting.set(edge.to, left);

        if (left === 0) ready.push(edge.to);
      }
  }

  return definition.nodes.flatMap((node) => (done.has(node.key) ? [] : [node.key]));
}

/** The upstream steps whose outputs have a field named `input`: who feeds that input. */
export function feedersOf(
  definition: WorkflowDefinition,
  nodeKey: string,
  input: string,
): string[] {
  return definition.edges.flatMap((edge) => {
    if (edge.to !== nodeKey || edge.from === TRIGGER_KEY) return [];

    const source = definition.nodes.find((node) => node.key === edge.from);

    return source?.outputs.some((port) => port.name === input) ? [source.key] : [];
  });
}

/**
 * True when the workflow has something that starts it on its own, declares a manual input, or
 * has a built-in step (a check: the hub or a scan starts it).
 */
export function hasStart(definition: WorkflowDefinition): boolean {
  return (
    definition.manual !== null ||
    definition.triggers.some((trigger) => trigger.enabled) ||
    builtinStepOf(definition) !== null
  );
}

/**
 * What must be fixed before the draft can publish: the structural problems, plus a step without
 * code, an input that no earlier step outputs, a step the trigger never reaches, and a workflow
 * with nothing that starts it. A manual-only workflow (`fill-field`) declares `manual`, which
 * counts as a start.
 */
export function publishProblems(definition: WorkflowDefinition): Problem[] {
  const problems = definitionProblems(definition);
  const add = (path: string, message: string) => problems.push({ path, message });

  if (definition.nodes.length === 0) add("nodes", "Add at least one step.");

  if (!hasStart(definition))
    add("triggers", "Add a trigger, or a manual input, so the workflow can start.");

  const reached = new Set<string>([TRIGGER_KEY]);

  for (let grew = true; grew; ) {
    grew = false;

    for (const edge of definition.edges)
      if (reached.has(edge.from) && !reached.has(edge.to)) {
        reached.add(edge.to);
        grew = true;
      }
  }

  for (const [index, node] of definition.nodes.entries()) {
    const at = `nodes[${index}]`;

    if (
      node.agent === null &&
      node.builtin === undefined &&
      node.browser === undefined &&
      (node.code === null || node.code.trim() === "")
    )
      add(`${at}.code`, `"${node.key}" has no code yet.`);

    if (!reached.has(node.key)) add(at, `"${node.key}" is not reachable from the trigger.`);

    for (const [portIndex, port] of node.inputs.entries())
      if (feedersOf(definition, node.key, port.name).length === 0)
        add(`${at}.inputs[${portIndex}]`, `No step before "${node.key}" outputs "${port.name}".`);
  }

  return problems;
}

export type DecodedDefinition =
  | { readonly ok: true; readonly definition: WorkflowDefinition }
  | { readonly ok: false; readonly problems: readonly Problem[] };

/**
 * Decodes stored or agent-written JSON into a definition and checks its structure. Shape errors
 * come first; the structural check runs only on a definition with the right shape.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the parse boundary for stored and agent-written JSON.
export function decodeDefinition(input: unknown): DecodedDefinition {
  const decoded = Schema.decodeUnknownResult(WorkflowDefinition)(input, { errors: "all" });

  if (Result.isFailure(decoded))
    return {
      ok: false,
      problems: formatIssue(decoded.failure.issue).issues.map((issue) => ({
        path: pathText(issue.path ?? []),
        message: issue.message,
      })),
    };

  const problems = definitionProblems(decoded.success);

  return problems.length > 0 ? { ok: false, problems } : { ok: true, definition: decoded.success };
}

/** A step is built in when it has a built-in action (ADR 0057). */
export function isBuiltinStep(node: Pick<WorkflowNode, "builtin">): boolean {
  return node.builtin !== undefined;
}

/** The definition's built-in step, or null for a workflow that is not a check. */
export function builtinStepOf(definition: Pick<WorkflowDefinition, "nodes">): WorkflowNode | null {
  return definition.nodes.find((node) => node.builtin !== undefined) ?? null;
}

/** A step is an agent step when it has agent settings. */
export function isAgentStep(node: Pick<WorkflowNode, "agent">): boolean {
  return node.agent !== null;
}

/** The agent step timeout in milliseconds. */
export function agentTimeoutMs(config: AgentStepConfig): number {
  return parseDuration(config.timeout ?? DEFAULT_AGENT_TIMEOUT) ?? 30 * 60_000;
}
