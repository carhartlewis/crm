import type { StepKind, TriggerKind, WorkflowQueueReason } from "./types";

/**
 * English copy for the workflow editor patterns. One place for every string, as `UI_COPY` is for
 * the shared patterns, so a later i18n layer can replace this module.
 */
export const WORKFLOW_COPY = {
  canvas: "Workflow",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit to view",
  noStepsTitle: "No steps yet",
  noStepsDescription: "The steps show here when the agent writes the workflow.",
  startsWhen: "Starts when",
  runsByHand: "When someone presses Run",
  writes: "Writes",
  writing: "Writing",
  editing: "Editing",
  each: (batch: number) => `Each, batches of ${batch}`,
  stepKind: {
    read: "Read",
    process: "Process",
    write: "Write",
    notify: "Notify",
    agent: "Agent",
    wait: "Wait",
  } satisfies Record<StepKind, string>,
  stepKindSpoken: {
    read: "read step",
    process: "process step",
    write: "write step",
    notify: "notify step",
    agent: "agent step",
    wait: "wait step",
  } satisfies Record<StepKind, string>,
  triggerKind: {
    event: "Event",
    schedule: "Schedule",
    manual: "Manual",
  } satisfies Record<TriggerKind, string>,
  stepLabel: (place: { index: number; total: number; name: string; kind: string; state: string }) =>
    `Step ${place.index} of ${place.total}, ${place.name}, ${place.kind}, ${place.state}`,
  triggerLabel: (state: string) => `Starts when, ${state}`,
  outcomeUnknown:
    "Comp AI may or may not have made this change. Check it before you run the workflow again.",

  // Detail panel
  close: "Close",
  details: "Details",
  lastRun: "Last run",
  code: "Code",
  inputs: "Inputs",
  outputs: "Outputs",
  grants: "Tools and apps",
  read: "Read",
  write: "Write",
  skill: "Skill",
  permissionMode: "Permission mode",
  permission: { auto: "Auto", manual: "Manual" },
  returns: "Returns",
  none: "None",
  notRunYet: "No runs yet",
  notRunYetDescription:
    "Its input, output and log show here after a run. Press Run now, or ask the agent for a preview.",
  input: "Input",
  output: "Output",
  wouldDo: "Would do",
  logTail: "Log tail",
  error: "Error",
  items: "Items",
  notFound: "Not found",
  openTranscript: "Open transcript",

  // Logs
  logs: "Logs",
  timeline: "Timeline",
  list: "List",
  logsView: "Logs view",
  runPicker: "Run",
  clearView: "Clear view",
  showLogs: "Show logs",
  hideLogs: "Hide logs",
  noLogs: "No logs yet",
  started: "Started",
  total: (time: string) => `Total ${time}`,
  queuedFor: (time: string) => `Queued ${time}`,
  totalQueued: (total: string, queued: string) => `Total ${total} · queued ${queued}`,
  queueReason: {
    workspace_limit: "Workspace limit",
    all_slots_busy: "All run slots are busy",
  } satisfies Record<WorkflowQueueReason, string>,
  runsAhead: (runs: number) => `${runs} ${runs === 1 ? "run" : "runs"} ahead`,
  took: (time: string) => `Took ${time}`,
  timelineRow: (row: { name: string; state: string; start: string; duration: string }) =>
    `${row.name}, ${row.state}, started at ${row.start} seconds, took ${row.duration} seconds`,
  timelineRowPending: (row: { name: string; state: string }) => `${row.name}, ${row.state}`,

  // Versions
  versionsTitle: "Versions",
  versionsDescription: "Restore a version to the draft. Nothing goes live until you publish.",
  noVersionsTitle: "No versions yet",
  noVersionsDescription: "A version is saved each time the workflow is published.",
  version: (revision: number) => `Version ${revision}`,
  active: "Active",
  restore: "Restore to draft",
  restoreTitle: (revision: number) => `Restore version ${revision} to the draft?`,
  restoreDescription:
    "The draft changes to this version. The active version keeps running until you publish.",

  // Confirm dialog
  cancel: "Cancel",
} as const;
