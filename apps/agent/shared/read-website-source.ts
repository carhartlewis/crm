import { defineTool } from "eve/tools";
import { z } from "zod";
import { codeStorage } from "@comp/core/code-storage";
import { siteRepo } from "./save-website-source.ts";

// The session and slug select the repository. The model never supplies a remote or credential.
export default defineTool({
  description:
    "List a saved website’s files and current commit, or read one source file from that commit to resume editing.",
  inputSchema: z.object({
    site: z.string().regex(/^[a-z0-9-]{1,64}$/),
    path: z.string().optional(),
    commit: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
  }),
  async execute({ site, path, commit }, ctx) {
    const storage = codeStorage(process.env["PIERRE_ORG"], process.env["PIERRE_PRIVATE_KEY"]);

    if (!storage) throw new Error("Code Storage credentials are missing.");
    const repo = siteRepo(ctx.session.id, site);
    const ref = commit ?? (await storage.head(repo));

    if (!ref) return { repo, files: [] };

    return path
      ? { repo, commit: ref, path, content: await storage.read(repo, path, ref) }
      : { repo, commit: ref, files: await storage.files(repo, ref) };
  },
});
