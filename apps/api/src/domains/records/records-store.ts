/**
 * The port for CRM record rows (companies, contacts, deals, activity) written through the API
 * (ADR 0062). `records-store-pg.ts` is the Postgres adapter and `records-store-memory.ts` the
 * in-memory one for tests.
 */
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import type { HubRecordInput } from "../hub/hub-store.ts";
import { prismaRecordStore } from "./records-store-pg.ts";

/** The CRM record tables written through the API. */
export type RecordTable = "company" | "contact" | "deal" | "activity";

/** A `jsonb` value, such as an activity's `meta`. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** One column's value as the ORM reads or writes it: text, numbers, flags, timestamps or JSON. */
export type RecordValue = JsonValue | Date | undefined;

/** A row as the ORM names its fields (camelCase), never the snake_case synced columns. */
export type RecordRow = Readonly<Record<string, RecordValue>>;

/** Columns being built up for one write, before they go to `insert` or `update`. */
export type RecordPatch = Record<string, RecordValue>;

export interface DealContactRow {
  readonly dealId: string;
  readonly contactId: string;
  readonly workspaceId: string;
  readonly role: string | null;
}

/** A company's profile columns, as workspace field rules read them. */
export interface CompanyProfile {
  readonly id: string;
  readonly industry: string | null;
  readonly employeeCount: string | null;
  readonly country: string | null;
  readonly city: string | null;
}

/** A company that has a domain but no logo yet. */
export interface LogoTarget {
  readonly id: string;
  readonly workspaceId: string;
  readonly domain: string;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** Row operations inside one transaction. Every write and read is scoped by workspace. */
export interface RecordTx {
  readonly companyProfiles: (workspaceId: string) => Call<readonly CompanyProfile[]>;
  readonly renameIndustry: (workspaceId: string, previous: string, next: string) => Call<void>;
  readonly profileRules: (workspaceId: string) => Call<string | null>;
  readonly canManageProfile: (workspaceId: string, userId: string) => Call<boolean>;
  readonly saveProfileRules: (workspaceId: string, rules: string) => Call<void>;
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** Whether any row has this id, in any workspace: ids are never reused. */
  readonly exists: (table: RecordTable, id: string) => Call<boolean>;
  readonly get: (table: RecordTable, workspaceId: string, id: string) => Call<RecordRow | null>;
  readonly insert: (table: RecordTable, row: RecordRow) => Call<void>;
  /**
   * `false` when no row has this id in this workspace. Always stamps `updatedAt`, so even an
   * empty patch changes the row and its txid reaches the shape.
   */
  readonly update: (
    table: RecordTable,
    workspaceId: string,
    id: string,
    patch: RecordRow,
  ) => Call<boolean>;
  readonly remove: (table: RecordTable, workspaceId: string, id: string) => Call<boolean>;
  /** The contacts at a company, archived ones included. */
  readonly contactsAt: (workspaceId: string, companyId: string) => Call<readonly RecordRow[]>;
  /**
   * Contacts that might be this person, archived ones included: the same email, a LinkedIn URL
   * that names this handle, or the same company. The caller decides which ones match.
   */
  readonly contactCandidates: (
    workspaceId: string,
    person: {
      readonly email: string | null;
      readonly linkedinHandle: string | null;
      readonly companyId: string | null;
    },
  ) => Call<readonly RecordRow[]>;
  /** Holds `key` until the transaction ends, so two writes that check-then-insert take turns. */
  readonly lock: (key: string) => Call<void>;
  /** Adds the contact to the deal, or sets their role when already on it. */
  readonly putDealContact: (row: DealContactRow) => Call<void>;
  readonly removeDealContact: (
    workspaceId: string,
    dealId: string,
    contactId: string,
  ) => Call<boolean>;
  /** Records an event in this transaction (ADR 0054): it exists only if the write commits. */
  readonly event: (event: HubRecordInput) => Call<void>;
}

export interface RecordStoreService {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /**
   * Runs the effect `fn` makes in one Postgres transaction and returns its result with that
   * transaction's id. A failure of the effect rolls the transaction back.
   */
  readonly transact: <A, E, R>(
    fn: (tx: RecordTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<{ readonly result: A; readonly txid: number }, E | StoreError, R>;
  /** Workspaces whose companies have profile values but no field rules saved yet. */
  readonly workspacesWithoutProfileRules: () => Call<readonly string[]>;
  /** The newest companies with a domain and no logo, at most `limit`, not archived. */
  readonly companiesWithoutLogo: (limit: number) => Call<readonly LogoTarget[]>;
}

export class RecordStore extends Context.Service<RecordStore, RecordStoreService>()(
  "@comp/api/records/RecordStore",
) {
  /** The Prisma 8 adapter, with the startup scans on the pool. */
  static readonly layer = Layer.effect(
    RecordStore,
    Effect.gen(function* () {
      return prismaRecordStore(yield* Database, yield* Postgres);
    }),
  );
}
