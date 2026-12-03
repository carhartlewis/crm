import { TRIGGER_KEY, type WorkflowDefinition, type WorkflowEdge } from "./definition.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "./json.ts";

/**
 * The run graph (spec 5.1): the order steps run in, which steps are ready, which steps a failure
 * skips, and what each step's inputs are. Ported from comp-neo's `graph.ts`.
 */

export const STEP_STATUSES = [
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "skipped",
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

/** The status of each step by key. A step with no entry is `pending`. */
export type StepStates = Readonly<Partial<Record<string, StepStatus>>>;

const FINISHED: ReadonlySet<StepStatus> = new Set(["succeeded", "failed", "skipped"]);

const statusOf = (states: StepStates, key: string): StepStatus => states[key] ?? "pending";

/**
 * The order the steps run in: a step comes after every step it has an edge from. Among steps that
 * could run, the one listed first in the definition goes first, so the order is stable. Steps in a
 * cycle (which validation refuses) are left out.
 */
export function topologicalOrder<N extends { readonly key: string }>(
  nodes: readonly N[],
  edges: readonly Pick<WorkflowEdge, "from" | "to">[],
): N[] {
  const index = new Map(nodes.map((node, at) => [node.key, at]));
  const waiting = new Map(nodes.map((node) => [node.key, 0]));

  for (const edge of edges)
    if (index.has(edge.from) && waiting.has(edge.to))
      waiting.set(edge.to, (waiting.get(edge.to) ?? 0) + 1);

  const ready = nodes.flatMap((node) => (waiting.get(node.key) === 0 ? [node.key] : []));
  const order: N[] = [];

  while (ready.length > 0) {
    ready.sort((a, b) => (index.get(a) ?? 0) - (index.get(b) ?? 0));

    const key = ready.shift();
    const node = nodes.find((candidate) => candidate.key === key);

    if (!node || key === undefined) continue;

    order.push(node);

    for (const edge of edges)
      if (edge.from === key && waiting.has(edge.to)) {
        const left = (waiting.get(edge.to) ?? 0) - 1;

        waiting.set(edge.to, left);

        if (left === 0) ready.push(edge.to);
      }
  }

  return order;
}

/** The steps a step waits for (the trigger is not a step). */
export function upstreamOf(definition: Pick<WorkflowDefinition, "edges">, key: string): string[] {
  return [
    ...new Set(
      definition.edges.flatMap((edge) =>
        edge.to === key && edge.from !== TRIGGER_KEY ? [edge.from] : [],
      ),
    ),
  ];
}

/** Every step that waits, directly or through others, for `key`. */
export function downstreamOf(definition: Pick<WorkflowDefinition, "edges">, key: string): string[] {
  const found = new Set<string>();
  const queue = [key];

  while (queue.length > 0) {
    const current = queue.shift();

    for (const edge of definition.edges)
      if (edge.from === current && !found.has(edge.to) && edge.to !== key) {
        found.add(edge.to);
        queue.push(edge.to);
      }
  }

  return [...found];
}

/**
 * The steps to run now (spec 5.1 step 3): not started, and every step they wait for succeeded. A
 * step that already succeeded never runs again, because its stored output feeds later steps. The
 * keys come in topological order.
 */
export function readySteps(
  definition: Pick<WorkflowDefinition, "nodes" | "edges">,
  states: StepStates,
): string[] {
  return topologicalOrder(definition.nodes, definition.edges).flatMap((node) =>
    statusOf(states, node.key) === "pending" &&
    upstreamOf(definition, node.key).every((key) => statusOf(states, key) === "succeeded")
      ? [node.key]
      : [],
  );
}

/**
 * The steps to mark `skipped` after a failure: every unfinished step downstream of a failed step,
 * in topological order. Steps that are running or waiting are left to finish.
 */
export function stepsToSkip(
  definition: Pick<WorkflowDefinition, "nodes" | "edges">,
  states: StepStates,
): string[] {
  const doomed = new Set<string>();

  for (const node of definition.nodes)
    if (statusOf(states, node.key) === "failed")
      for (const key of downstreamOf(definition, node.key)) doomed.add(key);

  return topologicalOrder(definition.nodes, definition.edges).flatMap((node) =>
    doomed.has(node.key) && statusOf(states, node.key) === "pending" ? [node.key] : [],
  );
}

export type RunPassOutcome = "succeeded" | "failed" | "waiting" | "running";

/**
 * How a run stands after a pass (spec 5.1 step 5). `skipped` is true when a step returned
 * `comp.skip`, which ends the run as succeeded. Otherwise: a failed step fails the run once nothing
 * else is running; a running or waiting step keeps the run waiting; and when every step succeeded
 * (or was skipped after a skip) the run succeeded. `running` means steps are still ready to start.
 */
export function runOutcome(
  definition: Pick<WorkflowDefinition, "nodes" | "edges">,
  states: StepStates,
  skipped = false,
): RunPassOutcome {
  const statuses = definition.nodes.map((node) => statusOf(states, node.key));
  const live = statuses.some((status) => status === "running" || status === "waiting");

  if (skipped) return live ? "waiting" : "succeeded";

  if (statuses.includes("failed")) return live ? "waiting" : "failed";

  if (live) return "waiting";

  if (statuses.every((status) => FINISHED.has(status))) return "succeeded";

  return readySteps(definition, states).length > 0 ? "running" : "failed";
}

/** What started the run: an event, a manual run (with its input), or a schedule. */
export type RunStart =
  | {
      readonly kind: "event";
      readonly event: {
        readonly type: string;
        readonly subjectId: string;
        readonly actorUserId: string | null;
        readonly occurredAt: string;
      };
    }
  | { readonly kind: "manual"; readonly manual: JsonObject }
  | { readonly kind: "schedule"; readonly scheduledAt: string };

export interface StepInputContext {
  readonly start: RunStart;
  /** The stored outputs of finished steps, by key. */
  readonly outputs: { readonly [key: string]: JsonValue | undefined };
  /** `state` from the step's last `comp.wait`, when it resumes. */
  readonly resume?: JsonValue;
  /** An `each` item: its batch and index. */
  readonly item?: { readonly items: readonly JsonValue[]; readonly index: number };
}

/** The `inputs` a step's code gets: its ports by name, plus what the engine sets. */
export interface StepInputs {
  [port: string]: JsonValue;
}

/**
 * The `inputs` object a step's code gets. Each input reads the field of the same name from the
 * output of the upstream step that outputs it (validation makes that step unique), or null. Every
 * step also gets `event` (or `manual`, or `schedule`), `$resume` when it resumes after `comp.wait`,
 * and `items` with `item_index` for an `each` item.
 */
export function stepInputs(
  definition: Pick<WorkflowDefinition, "nodes" | "edges">,
  nodeKey: string,
  context: StepInputContext,
): StepInputs {
  const node = definition.nodes.find((candidate) => candidate.key === nodeKey);
  const inputs: StepInputs = {};

  if (!node) return inputs;

  const upstream = upstreamOf(definition, nodeKey);

  for (const port of node.inputs) {
    const from = upstream.find((key) =>
      definition.nodes
        .find((candidate) => candidate.key === key)
        ?.outputs.some((output) => output.name === port.name),
    );

    const output = from === undefined ? undefined : context.outputs[from];

    inputs[port.name] = isJsonObject(output) ? (output[port.name] ?? null) : null;
  }

  if (context.start.kind === "event") inputs.event = context.start.event;
  else if (context.start.kind === "manual") inputs.manual = context.start.manual;
  else inputs.schedule = { scheduledAt: context.start.scheduledAt };

  if (context.resume !== undefined) inputs.$resume = context.resume;

  if (context.item) {
    inputs.items = context.item.items;
    inputs.item_index = context.item.index;
  }

  return inputs;
}
