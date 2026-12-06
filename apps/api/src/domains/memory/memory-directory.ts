/**
 * The port for the Comp AI rows memory reads (ADR 0062): members, the workspace and its records.
 * `memory-directory-pg.ts` is the Postgres adapter and `memory-directory-memory.ts` the
 * in-memory one for tests.
 */
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { prismaMemoryDirectory } from "./memory-directory-pg.ts";

export interface CompanyRow {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
}

export interface ContactRow {
  readonly id: string;
  readonly name: string;
  readonly title: string | null;
  readonly companyName: string | null;
}

export interface DealRow {
  readonly id: string;
  readonly name: string;
  readonly companyName: string | null;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly website: string;
}

type Call<A> = Effect.Effect<A, StoreError>;

export interface MemoryDirectoryService {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  readonly workspace: (id: string) => Call<WorkspaceRow | null>;
  readonly company: (workspaceId: string, id: string) => Call<CompanyRow | null>;
  /** Archived companies too: recall still names them and the agent can still file facts on them. */
  readonly companies: (workspaceId: string) => Call<readonly CompanyRow[]>;
  readonly contact: (workspaceId: string, id: string) => Call<ContactRow | null>;
  readonly deal: (workspaceId: string, id: string) => Call<DealRow | null>;
  readonly userName: (id: string) => Call<string | null>;
}

export class MemoryDirectory extends Context.Service<MemoryDirectory, MemoryDirectoryService>()(
  "@comp/api/memory/MemoryDirectory",
) {
  /** The Postgres adapter. */
  static readonly layer = Layer.effect(
    MemoryDirectory,
    Effect.gen(function* () {
      return prismaMemoryDirectory(yield* Database);
    }),
  );
}
