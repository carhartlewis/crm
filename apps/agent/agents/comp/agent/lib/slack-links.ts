import { isRecordOfKind } from "@comp/core/records";

// Slack's native Markdown renderer leaves a bare localhost URL as plain text.
export function slackRecordLinks(text: string, origin: string) {
  return text.replace(/https?:\/\/[^\s<>()`[\]]+/gu, (match, offset: number) => {
    if (text.slice(0, offset).endsWith("](")) return match;
    const href = match.replace(/[.,;!?]+$/u, "");
    const url = URL.parse(href);

    if (url?.origin !== origin) return match;

    const kind = { "/companies": "company", "/contacts": "contact", "/deals": "deal" }[
      url.pathname
    ];

    const [recordKind, id] = (url.searchParams.get("sheet") ?? "").split(":");

    if (
      (kind !== "company" && kind !== "contact" && kind !== "deal") ||
      recordKind !== kind ||
      !id ||
      !isRecordOfKind(kind, id)
    )
      return match;

    return `[Open ${kind} in Comp AI](${href})${match.slice(href.length)}`;
  });
}
