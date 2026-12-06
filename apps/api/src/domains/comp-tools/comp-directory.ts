import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { postgresDirectory } from "./comp-directory-pg.ts";

/** The workspace-scoped reads of the agent's tools (ADR 0018), always within one workspace. */

export interface DirectoryCompany {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly domain: string | null;
  readonly industry: string | null;
  readonly employee_count: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly ownerName: string | null;
  readonly contacts: number;
  readonly openDeals: number;
  readonly lastActivityAt: string | null;
  readonly createdAt: string;
  /** When the company was archived; lists leave archived records out, `get_company` does not. */
  readonly archivedAt: string | null;
  /** When research last finished with `complete` (the research presets skip a fresh record). */
  readonly enrichedAt: string | null;
}

export interface DirectoryContact {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly title: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly companyId: string | null;
  readonly companyName: string | null;
  readonly ownerName: string | null;
  readonly lastActivityAt: string | null;
  readonly archivedAt: string | null;
  readonly enrichedAt: string | null;
}

export interface DirectoryDeal {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly stage: string;
  readonly amount: string | null;
  readonly currency: string;
  readonly expectedCloseDate: string | null;
  readonly companyId: string;
  readonly companyName: string;
  readonly ownerName: string | null;
  readonly description: string | null;
  readonly closedReason: string | null;
  readonly lastActivityAt: string | null;
  readonly archivedAt: string | null;
}

export interface DirectoryMember {
  readonly id?: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
}

export interface DirectoryWorkspace {
  readonly name: string;
  readonly website: string;
}

/**
 * How a list is ordered. `name` is the default. `oldest` is creation order (oldest first, then by
 * id), and `after` (the previous page's `next`: the last record's creation time and id, or a
 * record id) pages through it: the list goes on after that record. Workflows that must see every
 * record (spec 9.1) page this way.
 */
export type ListPage =
  | { readonly order: "name" }
  | { readonly order: "oldest"; readonly after: string | null };

type Read<A> = Effect.Effect<A, StoreError>;

export interface CompDirectoryService {
  readonly companies: (
    workspaceId: string,
    query: string,
    limit: number,
    page?: ListPage,
  ) => Read<readonly DirectoryCompany[]>;
  readonly company: (workspaceId: string, id: string) => Read<DirectoryCompany | null>;
  /** An empty `companyId` or `dealId` doesn't filter. */
  readonly contacts: (
    workspaceId: string,
    query: string,
    filter: { readonly companyId: string; readonly dealId: string },
    limit: number,
    page?: ListPage,
  ) => Read<readonly DirectoryContact[]>;
  readonly contact: (workspaceId: string, id: string) => Read<DirectoryContact | null>;
  /** `stage`: a stage id, `open`, `closed`, or empty for all. An empty filter doesn't filter. */
  readonly deals: (
    workspaceId: string,
    query: string,
    filter: { readonly companyId: string; readonly contactId: string; readonly stage: string },
    limit: number,
    page?: ListPage,
  ) => Read<readonly DirectoryDeal[]>;
  readonly deal: (workspaceId: string, id: string) => Read<DirectoryDeal | null>;
  readonly members: (workspaceId: string) => Read<readonly DirectoryMember[]>;
  readonly workspace: (workspaceId: string) => Read<DirectoryWorkspace | null>;
}

export class CompDirectory extends Context.Service<CompDirectory, CompDirectoryService>()(
  "@comp/api/comp-tools/CompDirectory",
) {
  /** The Postgres adapter, over the shared pool. */
  static readonly layer = Layer.effect(
    CompDirectory,
    Effect.gen(function* () {
      return postgresDirectory(yield* Postgres);
    }),
  );
}
