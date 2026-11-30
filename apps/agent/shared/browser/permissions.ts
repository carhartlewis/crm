import { callDecision, type PermissionMode } from "@crm/core/chat";

/** Actions that only inspect the page or move the viewport; interactions can have side effects. */
export function browserReadsOnly(action: string) {
  return [
    "open",
    "snapshot",
    "read",
    "get",
    "screenshot",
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
