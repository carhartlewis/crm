import { parseBrowserCookies, type BrowserAction } from "@comp/core/browser";
import type { BrowserCommand } from "./broker.ts";

export function viewerCommand(action: BrowserAction): Omit<BrowserCommand, "id" | "expiresAt"> {
  const base = { source: "user" as const };

  switch (action.type) {
    case "control":
      return { ...base, args: [], owner: action.owner };
    case "cookies":
      return { ...base, args: [], cookies: parseBrowserCookies(action.cookies) };
    case "clearCookies":
      return { ...base, args: ["cookies", "clear"] };
    case "navigate":
      return { ...base, args: ["open", action.url] };
    case "tab":
      return { ...base, args: ["tab", action.id] };
    case "newTab":
      return { ...base, args: ["tab", "new"] };
    case "closeTab":
      return { ...base, args: ["tab", "close", action.id] };
    case "click":
      return {
        ...base,
        args: ["mouse", "click", String(Math.round(action.x)), String(Math.round(action.y))],
      };
    case "text":
      return { ...base, args: ["keyboard", "inserttext", action.text] };
    case "key":
      return { ...base, args: ["press", action.key] };
    case "resize":
      return {
        ...base,
        args: [
          "set",
          "viewport",
          String(action.width),
          String(action.height),
          String(action.scale),
        ],
      };
    case "scroll":
      return { ...base, args: ["scroll", action.direction, String(action.amount)] };
    default:
      return { ...base, args: [action.type] };
  }
}
