import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { toWorkspaceInput, workspaceSlug, type WorkspaceInput } from "@comp/core/workspace";
import { authClient } from "./auth.ts";
import { resetAuth, workspaceChanged } from "./session.ts";

/**
 * Creates a workspace (a better-auth organization; the server re-validates name and website).
 * The slug derives from the name; if it's taken, retries with a short random suffix.
 */
async function createWorkspace(value: WorkspaceInput) {
  const { name, website, setupAnswers } = toWorkspaceInput(value);
  const suffixes = [undefined, ...Array.from({ length: 3 }, () => crypto.randomUUID().slice(0, 4))];

  for (const suffix of suffixes) {
    // oxlint-disable-next-line no-await-in-loop -- each attempt depends on the previous one's result.
    const { data, error } = await authClient.organization.create({
      name,
      website,
      ...(setupAnswers && { metadata: { setupAnswers } }),
      slug: workspaceSlug(name, suffix),
    });

    if (data) return data;

    if (error?.code !== "ORGANIZATION_ALREADY_EXISTS") {
      throw new Error(error?.message ?? "Couldn't create the workspace");
    }
  }

  throw new Error("Couldn't find a free workspace URL. Try a different name.");
}

export const createWorkspaceMutation = mutationOptions({
  mutationKey: ["workspaces", "create"],
  mutationFn: createWorkspace,
});

/**
 * Makes another workspace active for this session, then reloads auth state for it. Route guards
 * call it directly, as a share link to another workspace's chat does (ADR 0066).
 */
export async function switchWorkspace(client: QueryClient, workspaceId: string) {
  const { error } = await authClient.organization.setActive({ organizationId: workspaceId });

  if (error) throw new Error(error.message ?? "Couldn't switch workspace");

  await workspaceChanged(client);
}

export const switchWorkspaceMutation = mutationOptions({
  mutationKey: ["workspaces", "switch"],
  mutationFn: (workspaceId: string, { client }) => switchWorkspace(client, workspaceId),
});

/**
 * Creates a workspace from inside the app and moves into it: the new workspace becomes active,
 * auth state reloads for it, and the previous workspace's synced data stops.
 */
export const createAndOpenWorkspaceMutation = mutationOptions({
  mutationKey: ["workspaces", "create-and-open"],
  mutationFn: async (value: WorkspaceInput, { client }) => {
    const workspace = await createWorkspace(value);
    const { error } = await authClient.organization.setActive({ organizationId: workspace.id });

    if (error) throw new Error(error.message ?? "Couldn't open the new workspace");

    await workspaceChanged(client);

    return workspace;
  },
});

/**
 * Renames the active workspace or changes its website. The server re-validates both, and a new
 * website brings its logo.
 */
export const updateWorkspaceMutation = mutationOptions({
  mutationKey: ["workspaces", "update"],
  mutationFn: async (
    {
      workspaceId,
      data,
    }: { workspaceId: string; data: Partial<Pick<WorkspaceInput, "name" | "website">> },
    { client },
  ) => {
    const { error } = await authClient.organization.update({ organizationId: workspaceId, data });

    if (error) throw new Error(error.message ?? "Couldn't save the workspace");

    await resetAuth(client);
  },
});
