/**
 * The port for workspace skills' rows (ADR 0062). Every read and write is scoped to one
 * workspace and fails with a `StoreError`; `skills-store-pg.ts` is the Postgres adapter and
 * `skills-store-memory.ts` the in-memory one for tests.
 */
import type { SkillPackage } from "@comp/integrations/skills-sh";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import type { Written } from "../../platform/txid.ts";
import { prismaSkillsStore } from "./skills-store-pg.ts";

export type Owner = { readonly workspaceId: string; readonly userId: string };

export interface SkillRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly files: Readonly<Record<string, string>>;
  readonly source: "skills.sh" | "custom";
  readonly sourceId: string | null;
  readonly enabled: boolean;
  readonly addedBy: { readonly id: string; readonly name: string } | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewSkill = SkillPackage & {
  readonly source: "skills.sh" | "custom";
  readonly sourceId: string | null;
  readonly enabled: boolean;
};

/** What the agent loads: enabled skills, with everything it needs. */
export interface AgentSkill {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly files: Readonly<Record<string, string>>;
}

type Call<A> = Effect.Effect<A, StoreError>;

export interface SkillsStoreService {
  readonly isMember: (owner: Owner) => Call<boolean>;
  readonly list: (workspaceId: string) => Call<readonly SkillRecord[]>;
  /** The workspace's enabled skills by name, with only what the agent loads. */
  readonly enabled: (workspaceId: string) => Call<readonly AgentSkill[]>;
  readonly find: (workspaceId: string, id: string) => Call<SkillRecord | null>;
  /**
   * The new skill's id; null when the workspace already has a skill with this name. Writes the
   * browser makes return their txid (ADR 0012): it awaits it in the synced rows.
   */
  readonly insert: (owner: Owner, skill: NewSkill, now: Date) => Call<Written<string | null>>;
  readonly setEnabled: (
    workspaceId: string,
    id: string,
    enabled: boolean,
    now: Date,
  ) => Call<Written<boolean>>;
  readonly remove: (workspaceId: string, id: string) => Call<Written<boolean>>;
}

export class SkillsStore extends Context.Service<SkillsStore, SkillsStoreService>()(
  "@comp/api/skills/SkillsStore",
) {
  /** The Postgres adapter. */
  static readonly layer = Layer.effect(
    SkillsStore,
    Effect.gen(function* () {
      return prismaSkillsStore(yield* Database);
    }),
  );
}
