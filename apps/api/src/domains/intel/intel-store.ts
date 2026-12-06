/**
 * The port for what the agent learns about records (ADR 0024): one transaction at a time, every
 * row scoped by workspace. `intel-store-pg.ts` is the Prisma adapter and `intel-store-memory.ts`
 * the in-memory one for tests.
 */
import type { ContactFactField } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import type { Written } from "../../platform/txid.ts";
import type { JsonValue } from "../records/records-store.ts";
import { prismaIntelStore } from "./intel-store-pg.ts";

export type RecordTable = "company" | "contact" | "deal";

/** A record the writes point at, with what they need of it. */
export interface RecordRef {
  readonly companyId: string | null;
  readonly lastActivityAt: Date | null;
}

export interface FactRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly contactId: string;
  readonly field: string;
  readonly value: string;
  readonly score: number;
  readonly band: string;
  readonly evidence: JsonValue;
  readonly sourceUrl: string | null;
  readonly status: string;
}

export interface FactPatch {
  status: string;
  decidedById?: string | null;
  decidedAt?: Date | null;
}

export interface BriefRow {
  readonly contactId: string;
  readonly workspaceId: string;
  readonly narrative: string;
  readonly sections: JsonValue;
  readonly sourceUrl: string | null;
  readonly refreshedAt: Date;
}

export type SyncKey = "emailThreadId" | "calendarEventId";

export interface LoggedActivity {
  readonly type: "email" | "meeting";
  readonly source: "email" | "calendar";
  readonly subject: string;
  readonly body: string | null;
  readonly occurredAt: Date;
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly dealId: string | null;
  readonly externalUrl: string | null;
  readonly meta: JsonValue;
}

export interface NewActivity extends LoggedActivity {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdById: string;
  readonly emailThreadId: string | null;
  readonly calendarEventId: string | null;
}

/** What a checked email or phone fact also sets on the contact. */
export interface ContactExtras {
  readonly emailStatus?: string | null;
  readonly emailVerifiedAt?: Date | null;
  readonly phoneStatus?: string | null;
  readonly phoneType?: string | null;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** Row operations inside one transaction, always scoped by workspace. */
export interface IntelTx {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  readonly record: (table: RecordTable, workspaceId: string, id: string) => Call<RecordRef | null>;
  /** Moves `last_activity_at` forward to `at`; never back. */
  readonly touch: (table: RecordTable, workspaceId: string, id: string, at: Date) => Call<void>;
  readonly fact: (workspaceId: string, id: string) => Call<FactRow | null>;
  /** The ids of a contact's facts for one field in one status. */
  readonly factIds: (
    workspaceId: string,
    contactId: string,
    field: string,
    status: string,
  ) => Call<string[]>;
  /** The values of a contact's facts for one field in one status. */
  readonly factValues: (
    workspaceId: string,
    contactId: string,
    field: string,
    status: string,
  ) => Call<string[]>;
  /** How the contact arrived (`RECORD_SOURCES`); null when it is missing. */
  readonly contactSource: (workspaceId: string, contactId: string) => Call<string | null>;
  /** A contact's value for one fact field; null when empty or the contact is missing. */
  readonly contactValue: (
    workspaceId: string,
    contactId: string,
    field: ContactFactField,
  ) => Call<string | null>;
  /** Sets a fact field, with the columns that describe it (an email's check, a phone's type). */
  readonly setContactValue: (
    workspaceId: string,
    contactId: string,
    field: ContactFactField,
    value: string,
    extra?: ContactExtras,
  ) => Call<void>;
  readonly insertFact: (row: FactRow) => Call<void>;
  readonly updateFact: (workspaceId: string, id: string, patch: FactPatch) => Call<void>;
  readonly putBrief: (row: BriefRow) => Call<void>;
  /** The id of the activity logged from this thread or event, if any. */
  readonly activityBy: (workspaceId: string, key: SyncKey, value: string) => Call<string | null>;
  readonly insertActivity: (row: NewActivity) => Call<void>;
  readonly updateActivity: (workspaceId: string, id: string, row: LoggedActivity) => Call<void>;
}

export interface IntelStoreService {
  /** Runs `f` in one transaction with its txid; a failure of `f` rolls it back. */
  readonly transact: <A, E>(
    f: (tx: IntelTx) => Effect.Effect<A, E>,
  ) => Effect.Effect<Written<A>, E | StoreError>;
}

export class IntelStore extends Context.Service<IntelStore, IntelStoreService>()(
  "@comp/api/intel/IntelStore",
) {
  /** The Prisma 8 adapter: ORM writes plus `pg_current_xact_id()` in the same transaction. */
  static readonly layer = Layer.effect(
    IntelStore,
    Effect.gen(function* () {
      return prismaIntelStore(yield* Database);
    }),
  );
}
