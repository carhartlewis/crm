import { Effect } from "effect";
import type { SkillRecord, SkillsStoreService } from "./skills-store.ts";

/**
 * In-process `SkillsStore` for tests. `members` lists `<workspace>:<user>` pairs; `names` gives
 * display names for users.
 */
export function createMemorySkillStore(
  members: readonly string[],
  names: Record<string, string> = {},
) {
  const rows: SkillRecord[] = [];
  const memberships = new Set(members);
  let lastTxid = 0;

  /** Each write is one transaction: the result and a new txid, like the Prisma store. */
  const written = <A>(result: A) => ({ result, txid: ++lastTxid });

  const store: SkillsStoreService = {
    isMember: ({ workspaceId, userId }) =>
      Effect.sync(() => memberships.has(`${workspaceId}:${userId}`)),
    list: (workspaceId) =>
      Effect.sync(() =>
        rows
          .filter((row) => row.workspaceId === workspaceId)
          .toSorted((a, b) => a.name.localeCompare(b.name)),
      ),
    enabled: (workspaceId) =>
      Effect.sync(() =>
        rows
          .filter((row) => row.workspaceId === workspaceId && row.enabled)
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map(({ name, description, content, files }) => ({ name, description, content, files })),
      ),
    find: (workspaceId, id) =>
      Effect.sync(
        () => rows.find((row) => row.workspaceId === workspaceId && row.id === id) ?? null,
      ),
    insert: ({ workspaceId, userId }, skill, now) =>
      Effect.sync(() => {
        if (rows.some((row) => row.workspaceId === workspaceId && row.name === skill.name))
          return written(null);

        const id = `skill_${rows.length + 1}`;

        rows.push({
          id,
          workspaceId,
          name: skill.name,
          description: skill.description,
          content: skill.content,
          files: skill.files,
          source: skill.source,
          sourceId: skill.sourceId,
          enabled: skill.enabled,
          addedBy: { id: userId, name: names[userId] ?? userId },
          createdAt: now,
          updatedAt: now,
        });

        return written<string | null>(id);
      }),
    setEnabled: (workspaceId, id, enabled, now) =>
      Effect.sync(() => {
        const index = rows.findIndex((row) => row.workspaceId === workspaceId && row.id === id);
        const row = rows[index];

        if (!row) return written(false);

        rows[index] = { ...row, enabled, updatedAt: now };

        return written(true);
      }),
    remove: (workspaceId, id) =>
      Effect.sync(() => {
        const index = rows.findIndex((row) => row.workspaceId === workspaceId && row.id === id);

        if (index === -1) return written(false);

        rows.splice(index, 1);

        return written(true);
      }),
  };

  return { store, rows };
}
