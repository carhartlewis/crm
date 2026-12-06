/** The Postgres adapter of `MemoryDirectory` (ADR 0062). */
import type { Db } from "@comp/core/db";
import { storeCall } from "../../platform/failures.ts";
import type { CompanyRow, MemoryDirectoryService } from "./memory-directory.ts";

function toCompany(row: { id: string; name: string; domain: string | null }): CompanyRow {
  return { id: row.id, name: row.name, domain: row.domain };
}

export function prismaMemoryDirectory(db: Db): MemoryDirectoryService {
  const orm = db.orm.public;

  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "memory.directory.isMember",
        async () =>
          (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
      ),
    workspace: (id) =>
      storeCall("memory.directory.workspace", async () => {
        const row = await orm.Workspace.where({ id }).first();

        return row ? { id: row.id, name: row.name, website: row.website } : null;
      }),
    company: (workspaceId, id) =>
      storeCall("memory.directory.company", async () => {
        const row = await orm.Company.where({ workspaceId, id }).first();

        return row ? toCompany(row) : null;
      }),
    companies: (workspaceId) =>
      storeCall("memory.directory.companies", async () =>
        (await orm.Company.where({ workspaceId }).select("id", "name", "domain").all()).map(
          toCompany,
        ),
      ),
    contact: (workspaceId, id) =>
      storeCall("memory.directory.contact", async () => {
        const row = await orm.Contact.where({ workspaceId, id }).first();

        if (!row) return null;

        const company = row.companyId
          ? await orm.Company.where({ workspaceId, id: row.companyId }).first()
          : null;

        return {
          id: row.id,
          name: [row.firstName, row.lastName].filter(Boolean).join(" "),
          title: row.title,
          companyName: company?.name ?? null,
        };
      }),
    deal: (workspaceId, id) =>
      storeCall("memory.directory.deal", async () => {
        const row = await orm.Deal.where({ workspaceId, id }).first();

        if (!row) return null;

        const company = await orm.Company.where({ workspaceId, id: row.companyId }).first();

        return { id: row.id, name: row.name, companyName: company?.name ?? null };
      }),
    userName: (id) =>
      storeCall(
        "memory.directory.userName",
        async () => (await orm.User.where({ id }).first())?.name ?? null,
      ),
  };
}
