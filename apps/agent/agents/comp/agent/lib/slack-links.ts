import { isRecordOfKind } from "@comp/core/records";

/** The list pages whose `?sheet=<kind>:<id>` links Slack shows as record links. */
const SHEET_PAGES = new Map<string, "task" | "person" | "policy" | "vendor" | "risk">([
  ["/tasks", "task"],
  ["/people", "person"],
  ["/policies", "policy"],
  ["/vendors", "vendor"],
  ["/risks", "risk"],
]);

// Slack's native Markdown renderer leaves a bare localhost URL as plain text.
export function slackRecordLinks(text: string, origin: string) {
  return text.replace(/https?:\/\/[^\s<>()`[\]]+/gu, (match, offset: number) => {
    if (text.slice(0, offset).endsWith("](")) return match;
    const href = match.replace(/[.,;!?]+$/u, "");
    const url = URL.parse(href);

    if (url?.origin !== origin) return match;

    const kind = SHEET_PAGES.get(url.pathname);
    const [recordKind, id] = (url.searchParams.get("sheet") ?? "").split(":");

    if (kind === undefined || recordKind !== kind || !id || !isRecordOfKind(kind, id)) return match;

    return `[Open ${kind} in Comp AI](${href})${match.slice(href.length)}`;
  });
}
