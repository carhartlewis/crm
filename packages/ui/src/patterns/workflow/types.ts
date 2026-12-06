// The workflow editor's view data. The app maps its synced rows and API
// answers into these shapes; nothing here calls an API, and nothing here
// imports the backend's schema. The canvas, the step detail, the logs and the
// list all read these types.

/** What a step does, as the agent labels it (spec 4.1). The label only; every kind is code or an agent session. */
export const AUTHORED_STEP_KINDS = ["read", "process", "write", "notify", "agent", "wait"] as const;

/**
 * Every kind a step can have: the agent's kinds, and `builtin`, the locked first step of a system
 * check that Comp AI runs itself (ADR 0057). Nobody writes a built-in step.
 */
export const STEP_KINDS = [...AUTHORED_STEP_KINDS, "builtin"] as const;

export type StepKind = (typeof STEP_KINDS)[number];

export const TRIGGER_KINDS = ["event", "schedule", "manual"] as const;

export type TriggerKind = (typeof TRIGGER_KINDS)[number];

/** The node ID of the trigger capsule, and the `from` of an edge that starts at the trigger. */
export const TRIGGER_ID = "trigger";

/**
 * The run state of one node, as the canvas, the logs, the timeline, the detail
 * panel and the list show it (spec 8.1). `RUN_STATE` maps each one to a mark and
 * a word.
 */
export const NODE_RUN_STATES = [
  "not_run",
  "queued",
  "waiting_slot",
  "waiting",
  "running",
  "agent_working",
  "each_running",
  "succeeded",
  "skipped",
  "failed",
  "outcome_unknown",
  "canceled",
] as const;

export type NodeRunState = (typeof NODE_RUN_STATES)[number];

/** One input or output of a step. */
export type Port = { name: string; description: string };

/** A connected app, for its logo. */
export type AppRef = { name: string; logo?: string | null };

/** A tool or a connected app that a step's code may call. */
export type StepGrant = {
  /** The tool's or the app's name, such as "get_contact" or "Slack". */
  name: string;
  access: "read" | "write";
  /** Set when the grant is a connected app. */
  app?: AppRef;
};

/** An agent step's settings, for the detail panel. */
export type AgentStepView = {
  skill: string;
  permissionMode: "auto" | "manual";
  returns: readonly { name: string; type: string; description: string }[];
};

/** How many batches of an `each` step have ended. */
export type ItemProgress = { succeeded: number; failed: number; total: number };

/** The agent is writing this step now (spec 8.4). */
export type StepWriting = {
  /** `settling` is the moment after the call landed, before the step is plain again. */
  phase: "adding" | "editing" | "settling";
  /** The field of the call that streams now, such as `name` or `label`. */
  field?: string;
};

/** One step of the graph, without its code. */
export type WorkflowStepView = {
  key: string;
  name: string;
  /** One line: who or what the step touches. */
  label: string;
  kind: StepKind;
  /** Set for a step that runs once per batch of a list. */
  each: { batch: number } | null;
  inputs: readonly Port[];
  outputs: readonly Port[];
  grants: readonly StepGrant[];
  agent: AgentStepView | null;
  /** False for an agent step, which has no code. */
  hasCode: boolean;
  /** Set while the agent writes the step. */
  writing?: StepWriting;
  /**
   * Set for a built-in step (kind `builtin`, ADR 0057): what the check does and when it starts.
   * Nobody can edit, move or delete it.
   */
  builtin?: BuiltinStepView;
};

/** A built-in step's lines, already in words. */
export type BuiltinStepView = {
  /** What the check does: "Keeps each control's evidence current from its signals." */
  description: string;
  /** When it starts: "Starts on 35 events", or "On each connection's scan interval". */
  starts: string;
};

/** One way the workflow starts, in words. */
export type TriggerView = {
  kind: TriggerKind;
  /** "When a company is created", "Every Monday at 09:00". */
  sentence: string;
  /** "Next: Mon 09:00", for a schedule. */
  next?: string;
};

/** An edge: `from` is a step key or `TRIGGER_ID`, `to` is a step key. */
export type WorkflowEdgeView = { from: string; to: string };

/** The workflow's graph as the canvas draws it. */
export type WorkflowView = {
  nodes: readonly WorkflowStepView[];
  edges: readonly WorkflowEdgeView[];
  triggers: readonly TriggerView[];
};

/** One step of one run. Times are ISO text, null until they happen. */
export type StepRunView = {
  state: NodeRunState;
  /** Place in the queue, from 1, while `queued`. */
  queuePosition?: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** When a `waiting` step runs again. */
  resumesAt?: string | null;
  /**
   * What a `waiting` step waits for, when someone can end the wait: `word` replaces "Resumes in"
   * ("Needs sign-in"), `line` says it under the card, and `action` labels the canvas's
   * `onWaitAction` button ("Sign in").
   */
  waitingFor?: { word: string; line: string; action?: string };
  /** The raw error text. A `[outcome_unknown] ` marker is read by `stepErrorText`. */
  error?: string;
  /** Live progress of an `each` step. */
  items?: ItemProgress;
  /** The step's input, output, preview writes and log tail, when the run is open. */
  input?: string;
  output?: string;
  wouldDo?: readonly string[];
  log?: string;
};

/** Why a queued run has not started. */
export type WorkflowQueueReason = "workspace_limit" | "all_slots_busy";

/** One run, with each step's state by step key. */
export type RunView = {
  id: string;
  state: NodeRunState;
  preview: boolean;
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  queue?: { reason: WorkflowQueueReason; ahead: number | null } | null;
  steps: Readonly<Record<string, StepRunView>>;
};

/** An `edit_workflow` call in flight, or landed in this turn. */
export type WritingCall = {
  id: string;
  /** The call's input as raw JSON text; incomplete while `writing`. */
  text: string;
  /**
   * `writing`: the input still streams. `written`: the input is whole and the
   * tool runs. `landed`: the edits were saved.
   */
  state: "writing" | "written" | "landed";
};

/** One line of the logs list. */
export type WorkflowLogEntry = {
  id: string;
  /** An ISO time. */
  at: string;
  step: string;
  state: NodeRunState;
  message: string;
  input?: string;
  output?: string;
  error?: string;
  log?: string;
};

/** One run in the logs dock's picker. */
export type WorkflowRunOption = {
  id: string;
  /** "28 Nov, 09:00 · Succeeded", already in words. */
  label: string;
};

/** One row of the run waterfall. Times are ISO text, null until they happen. */
export type WorkflowTimelineRow = {
  /** The step key, or `TRIGGER_ID`. */
  id: string;
  kind: "trigger" | "step";
  name: string;
  state: NodeRunState;
  startedAt: string | null;
  finishedAt: string | null;
  error?: string;
  /** What a waiting step waits for, in a word or two ("Needs sign-in"); its bar says it. */
  note?: string;
};

/** A run, for the waterfall. */
export type WorkflowRunTimeline = {
  /** Null leaves the queue band out. */
  queuedAt?: string | null;
  queue?: { reason: WorkflowQueueReason; ahead: number | null } | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The run is queued or running: its axis moves, and a running step's bar grows. */
  running: boolean;
  rows: readonly WorkflowTimelineRow[];
};
