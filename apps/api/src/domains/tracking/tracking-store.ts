/**
 * The port for website tracking's rows and rate counts (ADR 0024). Every call is scoped by
 * workspace and fails with a `StoreError`; `tracking-store-pg.ts` is the Postgres adapter and
 * `tracking-store-memory.ts` the in-memory one for tests.
 */
import type { VisitRow } from "@comp/core/tracking";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import { prismaTrackingStore } from "./tracking-store-pg.ts";

/** A visit to store: the visit's columns plus the record it was matched to, if any. */
export interface NewVisit {
  readonly id: string;
  readonly workspaceId: string;
  readonly visitorId: string;
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly path: string;
  readonly referrer: string | null;
  readonly utmSource: string | null;
  readonly utmMedium: string | null;
  readonly utmCampaign: string | null;
  readonly occurredAt: Date;
}

/** Who a visitor turned out to be. */
export interface VisitorMatch {
  readonly contactId: string | null;
  readonly companyId: string | null;
}

/** Whose visits to read. */
export type VisitTarget = { readonly companyId: string } | { readonly contactId: string };

type Call<A> = Effect.Effect<A, StoreError>;

export interface TrackingStoreService {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  readonly trackingKey: (workspaceId: string) => Call<string | null>;
  /** Sets or clears the key; touches only `tracking_key` of the workspace's settings row. */
  readonly setTrackingKey: (
    workspaceId: string,
    key: string | null,
  ) => Call<{ key: string | null; txid: number }>;
  readonly workspaceForKey: (key: string) => Call<string | null>;
  readonly recordExists: (
    table: "company" | "contact",
    workspaceId: string,
    id: string,
  ) => Call<boolean>;
  /** The contact with this (lowercase) email, preferring one that isn't archived. */
  readonly contactByEmail: (
    workspaceId: string,
    email: string,
  ) => Call<{ id: string; companyId: string | null } | null>;
  readonly companyByDomain: (workspaceId: string, domain: string) => Call<string | null>;
  /** Who this visitor's latest visit was matched to, or `null`. */
  readonly visitorMatch: (workspaceId: string, visitorId: string) => Call<VisitorMatch | null>;
  /** Matches every visit of this visitor to the contact and company; a `null` keeps the old. */
  readonly matchVisitor: (
    workspaceId: string,
    visitorId: string,
    match: VisitorMatch,
  ) => Call<void>;
  readonly insertVisit: (visit: NewVisit) => Call<void>;
  readonly visits: (workspaceId: string, target: VisitTarget) => Call<readonly VisitRow[]>;
  /** Counts one call in a window that starts at the first call; returns the window's count. */
  readonly countCall: (counter: string, windowSeconds: number) => Call<number>;
}

export class TrackingStore extends Context.Service<TrackingStore, TrackingStoreService>()(
  "@comp/api/tracking/TrackingStore",
) {
  /** The Postgres adapter, with rate counts in Redis. */
  static readonly layer = Layer.effect(
    TrackingStore,
    Effect.gen(function* () {
      return prismaTrackingStore(yield* Database, yield* Kv);
    }),
  );
}
