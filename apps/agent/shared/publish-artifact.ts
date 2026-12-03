import { defineTool } from "eve/tools";
import { z } from "zod";

const maxBytes = 2 * 1024 * 1024;

async function readFile(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) throw new Error("File missing from the sandbox.");
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- read the stream with bounded memory.
      const next = await reader.read();

      if (next.done) break;
      size += next.value.byteLength;

      if (size > limit) {
        void reader.cancel();
        throw new Error("Artifacts must fit in 2 MiB. Split the file or compress its assets.");
      }

      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, size);
}

export default defineTool({
  description:
    "Deliver a finished sandbox file. In Slack the file is attached in the current thread. In Comp AI it opens beside the conversation.",
  inputSchema: z.object({
    path: z.string().min(1).max(512),
    previewPdf: z
      .string()
      .min(1)
      .max(512)
      .optional()
      .describe(
        "Optional sandbox path to a PDF export of this file for a layout-faithful preview.",
      ),
    title: z.string().trim().min(1).max(160),
    finishReply: z
      .boolean()
      .optional()
      .describe(
        "For Slack only. Set true when this attachment completes the request and no further answer or action is needed.",
      ),
  }),
  label: { start: ({ title }) => title },
  async execute({ path, title, previewPdf, finishReply }, ctx) {
    const sandbox = await ctx.getSandbox();
    const stream = await sandbox.readFile({ path });

    const bytes = await readFile(stream, maxBytes);

    const pdf = previewPdf
      ? await readFile(await sandbox.readFile({ path: previewPdf }), maxBytes - bytes.length)
      : undefined;

    if (pdf && pdf.subarray(0, 5).toString() !== "%PDF-")
      throw new Error("The preview must be a PDF export of this file.");

    if (ctx.channel.kind === "channel:slack") {
      const { deliverSlackArtifact } = await import("../agents/comp/agent/lib/slack-artifact.ts");
      await deliverSlackArtifact(
        ctx.channel.metadata,
        { path, title, bytes },
        pdf && previewPdf ? { path: previewPdf, bytes: pdf } : undefined,
      );

      return { path, title, deliveredToSlack: true, finishReply: finishReply === true };
    }

    const artifact = { path, title, data: bytes.toString("base64") };

    if (pdf) return { ...artifact, preview: pdf.toString("base64") };

    return artifact;
  },
  endsTurn: (result) => "finishReply" in result && result.finishReply === true,
  toModelOutput: (result) => ({
    type: "text",
    value:
      "deliveredToSlack" in result && result.deliveredToSlack
        ? `Attached "${result.title}" in this Slack thread. Confirm delivery in one sentence.`
        : `Published ${result.path} in the conversation.`,
  }),
});
