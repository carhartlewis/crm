import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Publish an authored text file in the workflow conversation. To revise it, supply the complete updated source with the same filename.",
  inputSchema: z.object({
    path: z.string().regex(/^[^/\\]{1,128}$/),
    title: z.string().trim().min(1).max(160),
    content: z.string().max(100000),
  }),
  label: { start: ({ title }) => title },
  execute: ({ path, title, content }) => ({
    path,
    title,
    data: Buffer.from(content).toString("base64"),
  }),
  toModelOutput: ({ path }) => ({ type: "text", value: `Published ${path}.` }),
});
