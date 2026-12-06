/** In-memory `TrackingStore` for tests (ADR 0062). Rate windows follow the Effect `Clock`. */
import { Clock, Effect } from "effect";
import type {
  NewVisit,
  TrackingStoreService,
  VisitorMatch,
  VisitTarget,
} from "./tracking-store.ts";

interface MemoryContact {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string | null;
  readonly companyId: string | null;
  readonly archived?: boolean;
}

interface MemoryCompany {
  readonly id: string;
  readonly workspaceId: string;
  readonly domain: string | null;
}

const isTarget = (visit: NewVisit, target: VisitTarget) =>
  "companyId" in target
    ? visit.companyId === target.companyId
    : visit.contactId === target.contactId;

/** Members are `workspaceId:userId` pairs. `visits()` shows what the store holds. */
export function memoryTrackingStore(seed: {
  members: Iterable<string>;
  contacts?: readonly MemoryContact[];
  companies?: readonly MemoryCompany[];
}) {
  const members = new Set(seed.members);
  const keys = new Map<string, string | null>();
  const contacts = [...(seed.contacts ?? [])];
  const companies = [...(seed.companies ?? [])];
  const visits: NewVisit[] = [];
  const counters = new Map<string, { count: number; endsAt: number }>();

  let txid = 0;

  const store: TrackingStoreService = {
    isMember: (workspaceId, userId) => Effect.sync(() => members.has(`${workspaceId}:${userId}`)),
    trackingKey: (workspaceId) => Effect.sync(() => keys.get(workspaceId) ?? null),
    setTrackingKey: (workspaceId, key) =>
      Effect.sync(() => {
        const saved = key === null ? null : (keys.get(workspaceId) ?? key);
        keys.set(workspaceId, saved);
        txid += 1;

        return { key: saved, txid };
      }),
    workspaceForKey: (key) =>
      Effect.sync(() => [...keys].find(([, value]) => value === key)?.[0] ?? null),
    recordExists: (table, workspaceId, id) =>
      Effect.sync(() =>
        (table === "company" ? companies : contacts).some(
          (row) => row.id === id && row.workspaceId === workspaceId,
        ),
      ),
    contactByEmail: (workspaceId, email) =>
      Effect.sync(() => {
        const matches = contacts.filter(
          (row) => row.workspaceId === workspaceId && row.email === email,
        );

        const contact = matches.find((row) => !row.archived) ?? matches[0];

        return contact ? { id: contact.id, companyId: contact.companyId } : null;
      }),
    companyByDomain: (workspaceId, domain) =>
      Effect.sync(
        () =>
          companies.find((row) => row.workspaceId === workspaceId && row.domain === domain)?.id ??
          null,
      ),
    visitorMatch: (workspaceId, visitorId) =>
      Effect.sync(() => {
        const latest = visits
          .filter((visit) => visit.workspaceId === workspaceId && visit.visitorId === visitorId)
          .toSorted((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];

        return latest && (latest.contactId || latest.companyId)
          ? { contactId: latest.contactId, companyId: latest.companyId }
          : null;
      }),
    matchVisitor: (workspaceId, visitorId, match: VisitorMatch) =>
      Effect.sync(() => {
        for (const [index, visit] of visits.entries()) {
          if (visit.workspaceId !== workspaceId || visit.visitorId !== visitorId) continue;

          visits[index] = {
            ...visit,
            contactId: match.contactId ?? visit.contactId,
            companyId: match.companyId ?? visit.companyId,
          };
        }
      }),
    insertVisit: (visit) =>
      Effect.sync(() => {
        visits.push(visit);
      }),
    visits: (workspaceId, target) =>
      Effect.sync(() =>
        visits.filter((visit) => visit.workspaceId === workspaceId && isTarget(visit, target)),
      ),
    countCall: (counter, windowSeconds) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const current = counters.get(counter);

        const next =
          current && now < current.endsAt
            ? { ...current, count: current.count + 1 }
            : { count: 1, endsAt: now + windowSeconds * 1000 };

        counters.set(counter, next);

        return next.count;
      }),
  };

  return { store, visits: () => visits, keys };
}
