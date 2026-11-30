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
