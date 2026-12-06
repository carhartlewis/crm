import { NoActiveWorkspace, NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { isContactId } from "@comp/core/records";
import { isCompanyId } from "@comp/core/company";
import {
  createTrackingKey,
  type CollectPayload,
  emailDomain,
  identifyEmail,
  type IdentifyPayload,
  visitInput,
  type WebsiteActivity,
  websiteRollup,
} from "@comp/core/tracking";
import { Context, DateTime, Effect, Layer } from "effect";
import { authorizeWorkspace } from "../companies/companies-rules.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import { TrackingStore, type VisitorMatch } from "./tracking-store.ts";

/** Page views and identify calls allowed per key and IP address each minute. */
export const TRACKING_RATE_LIMIT = 120;
const RATE_WINDOW_SECONDS = 60;

/** The answer to a public snippet call: 204, or why it was refused. */
export type PublicOutcome =
  | { readonly status: 204 }
  | { readonly status: 400 | 404 | 429; readonly message: string };

const accepted: PublicOutcome = { status: 204 };

/** A body that isn't a valid snippet call. */
export const badRequest: PublicOutcome = { status: 400, message: "Invalid request" };

const unknownKey: PublicOutcome = { status: 404, message: "Unknown tracking key" };
const tooMany: PublicOutcome = { status: 429, message: "Too many requests" };

type MemberCall<A> = Effect.Effect<A, NoActiveWorkspace | NotFound>;

export interface TrackingService {
  readonly settings: (actor: Actor) => MemberCall<{ key: string | null }>;
  readonly enable: (actor: Actor) => MemberCall<{ key: string | null; txid: number }>;
  readonly disable: (actor: Actor) => MemberCall<{ txid: number }>;
  readonly activity: (
    actor: Actor,
    kind: "company" | "contact",
    id: string,
  ) => MemberCall<WebsiteActivity | null>;
  /** A page view from the snippet. */
  readonly collect: (
    payload: CollectPayload,
    ip: string | undefined,
  ) => Effect.Effect<PublicOutcome>;
  /** `window.crm.identify(email)`. */
  readonly identify: (
    payload: IdentifyPayload,
    ip: string | undefined,
  ) => Effect.Effect<PublicOutcome>;
}

export class Tracking extends Context.Service<Tracking, TrackingService>()(
  "@comp/api/tracking/Tracking",
) {
  /** Needs a `TrackingStore`: `TrackingStore.layer` in the app, a memory store in tests. */
  static readonly layer = Layer.effect(
    Tracking,
    Effect.gen(function* () {
      const store = yield* TrackingStore;

      const workspaceOf = Effect.fnUntraced(function* (actor: Actor) {
        const isMember = actor.activeWorkspaceId
          ? yield* store.isMember(actor.activeWorkspaceId, actor.userId)
          : false;

        const decision = authorizeWorkspace({
          activeWorkspaceId: actor.activeWorkspaceId,
          isMember,
        });

        if (!decision.ok) return yield* new NoActiveWorkspace({ message: decision.message });

        return decision.value;
      });

      /** Counts a call against its key and address; `false` once over the limit. */
      const withinLimit = (key: string, ip: string | undefined) =>
        store
          .countCall(`tracking:rate:${key}:${ip ?? "unknown"}`, RATE_WINDOW_SECONDS)
          .pipe(Effect.map((count) => count <= TRACKING_RATE_LIMIT));

      const settings = Effect.fn("Tracking.settings")(function* (actor: Actor) {
        const workspaceId = yield* workspaceOf(actor);

        return { key: yield* store.trackingKey(workspaceId) };
      }, dieOnStoreError);

      const enable = Effect.fn("Tracking.enable")(function* (actor: Actor) {
        const workspaceId = yield* workspaceOf(actor);

        return yield* store.setTrackingKey(workspaceId, createTrackingKey());
      }, dieOnStoreError);

      const disable = Effect.fn("Tracking.disable")(function* (actor: Actor) {
        const workspaceId = yield* workspaceOf(actor);

        return yield* store.setTrackingKey(workspaceId, null);
      }, dieOnStoreError);

      const activity = Effect.fn("Tracking.activity")(function* (
        actor: Actor,
        kind: "company" | "contact",
        id: string,
      ) {
        const workspaceId = yield* workspaceOf(actor);
        const valid = kind === "company" ? isCompanyId(id) : isContactId(id);
        const label = kind === "company" ? "Company" : "Contact";

        if (!valid || !(yield* store.recordExists(kind, workspaceId, id))) {
          return yield* new NotFound({ message: `${label} not found` });
        }

        const visits = yield* store.visits(
          workspaceId,
          kind === "company" ? { companyId: id } : { contactId: id },
        );

        return websiteRollup(visits);
      }, dieOnStoreError);

      const collect = Effect.fn("Tracking.collect")(function* (
        payload: CollectPayload,
        ip: string | undefined,
      ) {
        if (!(yield* withinLimit(payload.key, ip))) return tooMany;

        const workspaceId = yield* store.workspaceForKey(payload.key);

        if (!workspaceId) return unknownKey;

        const input = visitInput(payload);

        // A visitor identified earlier keeps their contact; a domain the site passes names the
        // company when nothing else does.
        const known = yield* store.visitorMatch(workspaceId, input.visitorId);

        const domainCompany =
          !known?.companyId && input.companyDomain
            ? yield* store.companyByDomain(workspaceId, input.companyDomain)
            : null;

        yield* store.insertVisit({
          id: createId(ID_PREFIXES.website_visit),
          workspaceId,
          visitorId: input.visitorId,
          contactId: known?.contactId ?? null,
          companyId: known?.companyId ?? domainCompany,
          path: input.path,
          referrer: input.referrer,
          utmSource: input.utmSource,
          utmMedium: input.utmMedium,
          utmCampaign: input.utmCampaign,
          occurredAt: yield* DateTime.nowAsDate,
        });

        return accepted;
      }, dieOnStoreError);

      const identify = Effect.fn("Tracking.identify")(function* (
        payload: IdentifyPayload,
        ip: string | undefined,
      ) {
        const email = identifyEmail(payload.email);

        if (!email) return badRequest;

        if (!(yield* withinLimit(payload.key, ip))) return tooMany;

        const workspaceId = yield* store.workspaceForKey(payload.key);

        if (!workspaceId) return unknownKey;

        const contact = yield* store.contactByEmail(workspaceId, email);

        // Without a contact, the email's domain may still name a company.
        const companyId =
          contact?.companyId ?? (yield* store.companyByDomain(workspaceId, emailDomain(email)));

        const match: VisitorMatch = { contactId: contact?.id ?? null, companyId };

        if (match.contactId || match.companyId) {
          yield* store.matchVisitor(workspaceId, payload.visitor_id, match);
        }

        // Always 204: the answer never says whether an email belongs to a contact.
        return accepted;
      }, dieOnStoreError);

      return Tracking.of({ settings, enable, disable, activity, collect, identify });
    }),
  );
}
