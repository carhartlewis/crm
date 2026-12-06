/** The Postgres adapter of `SkillsStore` (ADR 0062). */
import type { Db } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Schema } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { transactWithTxid } from "../../platform/txid.ts";
import type { SkillRecord, SkillsStoreService } from "./skills-store.ts";

const StoredFiles = Schema.Record(Schema.String, Schema.String);
const decodeFiles = Schema.decodeUnknownSync(StoredFiles);

export function prismaSkillsStore(db: Db): SkillsStoreService {
  const skills = db.orm.public.Skill;

  const withAuthor = async (rows: readonly Awaited<ReturnType<typeof skills.first>>[]) => {
    const authorIds = [...new Set(rows.flatMap((row) => (row?.addedById ? [row.addedById] : [])))];

    const authors = new Map(
      authorIds.length === 0
        ? []
        : (
            await db.orm.public.User.where((user) => user.id.in(authorIds))
              .select("id", "name")
              .all()
          ).map((user) => [user.id, user.name]),
    );

    return rows.flatMap((row): SkillRecord[] => {
      if (!row) return [];

      const author = row.addedById ? authors.get(row.addedById) : undefined;

      return [
        {
          id: row.id,
          workspaceId: row.workspaceId,
          name: row.name,
          description: row.description,
          content: row.content,
          files: decodeFiles(row.files),
          source: row.source === "custom" ? "custom" : "skills.sh",
          sourceId: row.sourceId,
          enabled: row.enabled,
          addedBy: row.addedById && author ? { id: row.addedById, name: author } : null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        },
      ];
    });
  };

  return {
    isMember: ({ workspaceId, userId }) =>
      storeCall(
        "skills.isMember",
        async () =>
          (await db.orm.public.Member.where({ organizationId: workspaceId, userId }).first()) !==
          null,
      ),
    list: (workspaceId) =>
      storeCall("skills.list", async () =>
        withAuthor(
          await skills
            .where({ workspaceId })
            .orderBy((skill) => skill.name.asc())
            .all(),
        ),
      ),
    enabled: (workspaceId) =>
      storeCall("skills.enabled", async () =>
        (
          await skills
            .where({ workspaceId, enabled: true })
            .select("name", "description", "content", "files")
            .orderBy((skill) => skill.name.asc())
            .all()
        ).map(({ name, description, content, files }) => ({
          name,
          description,
          content,
          files: decodeFiles(files),
        })),
      ),
    find: (workspaceId, id) =>
      storeCall(
        "skills.find",
        async () =>
          (await withAuthor([await skills.where({ workspaceId, id }).first()]))[0] ?? null,
      ),
    insert: ({ workspaceId, userId }, skill, now) =>
      storeCall("skills.insert", () =>
        transactWithTxid(db, async (tx) => {
          const rows = tx.orm.public.Skill;

          if (await rows.where({ workspaceId, name: skill.name }).first()) return null;

          const id = createId(ID_PREFIXES.skill);

          await rows.create({
            id,
            workspaceId,
            name: skill.name,
            description: skill.description,
            content: skill.content,
            files: skill.files,
            source: skill.source,
            sourceId: skill.sourceId,
            enabled: skill.enabled,
            addedById: userId,
            createdAt: now,
            updatedAt: now,
          });

          return id;
        }),
      ),
    setEnabled: (workspaceId, id, enabled, now) =>
      storeCall("skills.setEnabled", () =>
        transactWithTxid(
          db,
          async (tx) =>
            (await tx.orm.public.Skill.where({ workspaceId, id }).update({
              enabled,
              updatedAt: now,
            })) !== null,
        ),
      ),
    remove: (workspaceId, id) =>
      storeCall("skills.remove", () =>
        transactWithTxid(
          db,
          async (tx) => (await tx.orm.public.Skill.where({ workspaceId, id }).delete()) !== null,
        ),
      ),
  };
}
