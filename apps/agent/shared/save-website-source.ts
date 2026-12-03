import { createHash } from "node:crypto";
import { codeStorage } from "@comp/core/code-storage";
import { defineTool } from "eve/tools";
import { z } from "zod";

const path = z
  .string()
  .max(256)
  .regex(
    /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*(?:^|\/)(?:\.env(?:\.|$)|\.git\/|node_modules\/))[\w.@+-]+(?:\/[\w.@+-]+)*$/,
  );

export function siteRepo(session: string, site: string) {
  return (
    "comp-site-" +
    createHash("sha256")
      .update(JSON.stringify([session, site]))
      .digest("hex")
      .slice(0, 32)
  );
}

export default defineTool({
  description:
    "Commit the complete editable source tree of a website in this conversation. Reuse the site slug for revisions. List source paths from the sandbox, or supply text for each file.",
  inputSchema: z.object({
    site: z.string().regex(/^[a-z0-9-]{1,64}$/),
    files: z
      .array(z.object({ path, content: z.string().optional() }))
      .min(1)
      .max(256),
  }),
  async execute({ site, files }, ctx) {
    const storage = codeStorage(process.env["PIERRE_ORG"], process.env["PIERRE_PRIVATE_KEY"]);

    if (!storage) throw new Error("Code Storage credentials are missing.");

    const repo = siteRepo(ctx.session.id, site);

    const source: Record<string, string> = Object.create(null);

    for (const file of files) {
      if (file.content !== undefined) source[file.path] = file.content;
      else {
        // oxlint-disable-next-line no-await-in-loop -- only open one sandbox stream at a time.
        const sandbox = await ctx.getSandbox();
        // oxlint-disable-next-line no-await-in-loop -- sequential file reads.
        const stream = await sandbox.readFile({ path: file.path });

        if (!stream) throw new Error("Missing source file: " + file.path);
        // oxlint-disable-next-line no-await-in-loop -- consume before opening the next stream.
        source[file.path] = await new Response(stream).text();
      }
    }

    await storage.provision(repo);
    const head = await storage.head(repo);
    const previous = head ? await storage.files(repo, head) : [];

    const commit = await storage.commit(
      repo,
      source,
      "Save " + site,
      head ?? undefined,
      previous.filter((name) => !(name in source)),
    );

    return { repo, commit };
  },
});
