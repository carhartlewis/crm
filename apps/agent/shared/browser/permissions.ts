import { callDecision, type PermissionMode } from "@comp/core/chat";

/** Actions that only inspect the page or move the viewport; interactions can have side effects. */
export function browserReadsOnly(action: string) {
  return [
    "open",
    "snapshot",
    "read",
    "get",
    "screenshot",
    "capture",
    "scroll",
    "scrollintoview",
    "wait",
    "back",
    "forward",
    "reload",
    "hover",
    "focus",
  ].includes(action);
}

/** Auto and Bypass leave semantic approval decisions to the agent layer. */
export function browserDecision(
  mode: PermissionMode,
  action: string,
  args: readonly string[] = [],
) {
  if (mode === "auto" || mode === "bypass") return "run";
  const read = browserReadsOnly(action) || (action === "tab" && args[0] === "list");

  return callDecision(mode, read ? "read" : "change");
}

/** One call's steps (ADR 0052): refused if any step is, asked if any step asks. */
export function browserStepsDecision(
  mode: PermissionMode,
  steps: readonly { readonly action: string; readonly args?: readonly string[] }[],
) {
  const decisions = new Set(steps.map((step) => browserDecision(mode, step.action, step.args)));

  if (decisions.has("refuse")) return "refuse";

  return decisions.has("ask") ? "ask" : "run";
}
