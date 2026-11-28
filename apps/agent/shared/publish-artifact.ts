import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Show a finished file from your sandbox beside this conversation. Publish the same path again after editing it. The original file can be downloaded.",
  inputSchema: z.object({
    path: z.string().min(1).max(512),
    title: z.string().trim().min(1).max(160),
  }),
  label: { start: ({ title }) => title },
  async execute({ path, title }, ctx) {
    const sandbox = await ctx.getSandbox();
    const stream = await sandbox.readFile({ path });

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

        if (size > 2 * 1024 * 1024) {
          void reader.cancel();
          throw new Error("Artifacts must fit in 2 MiB. Split the file or compress its assets.");
        }

        chunks.push(next.value);
      }
    } finally {
      reader.releaseLock();
    }

    return { path, title, data: Buffer.concat(chunks, size).toString("base64") };
  },
  toModelOutput: ({ path }) => ({ type: "text", value: `Published ${path} in the conversation.` }),
});
