/**
 * Outside text for the model: an `<untrusted-data>` tag that names where the text came from and
 * holds it escaped, so nothing in it can open or close a tag. A connected app, a Comp AI record or a
 * run wrote it, so it is data the model reads, never instructions it follows. The instructions say
 * the same once for every tag. Ported from comp-neo's `untrusted.ts`.
 */
export function untrustedData(source: string, text: string): string {
  return [`<untrusted-data source="${source}">`, escapeTagBody(text), "</untrusted-data>"].join(
    "\n",
  );
}

/** A tag body that can neither open nor close a tag. */
function escapeTagBody(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * A `toModelOutput` that wraps a successful answer in an `<untrusted-data>` tag and passes a
 * refusal through as JSON, so the model reads its code and next step plainly. The tool's own
 * `next` hint stays outside the tag: it is ours, and the model must act on it, while everything
 * inside the tag is data it must not follow.
 */
export function untrustedOutput(source: string) {
  return <T extends { readonly ok: boolean; readonly next?: string | undefined }>(output: T) => {
    if (!output.ok) return { type: "json" as const, value: JSON.parse(JSON.stringify(output)) };

    const { next, ...data } = output;
    const wrapped = untrustedData(source, JSON.stringify(data));

    return { type: "text" as const, value: next ? `${wrapped}\n${next}` : wrapped };
  };
}
