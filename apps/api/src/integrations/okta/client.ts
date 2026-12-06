import type { FetchFn } from "@comp/integrations/oauth-client";
import { Schema } from "effect";

/**
 * The Okta Management API, read-only (spec 9.1.1, phase 3): users with their status, their MFA
 * factors, admin role assignments, and apps. The connection's API token is a read-only
 * administrator's, sent as `SSWS`. The client calls only the connection's own Okta host, which
 * `oktaHost` checks is an `okta.com` or `oktapreview.com` org, never another domain.
 */

const OKTA_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:okta|oktapreview)\.com$/;

/**
 * The Okta org host of a domain as people type it (`acme.okta.com`, `https://acme.okta.com/`), or
 * null when it is not an Okta org.
 */
export function oktaHost(domain: string): string | null {
  const host = domain
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/+$/, "");

  return OKTA_HOST.test(host) ? host : null;
}

export const OktaUser = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  created: Schema.optional(Schema.NullOr(Schema.String)),
  activated: Schema.optional(Schema.NullOr(Schema.String)),
  lastLogin: Schema.optional(Schema.NullOr(Schema.String)),
  passwordChanged: Schema.optional(Schema.NullOr(Schema.String)),
  profile: Schema.Struct({
    login: Schema.String,
    email: Schema.optional(Schema.NullOr(Schema.String)),
    firstName: Schema.optional(Schema.NullOr(Schema.String)),
    lastName: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});

export type OktaUser = typeof OktaUser.Type;

export const OktaFactor = Schema.Struct({
  id: Schema.String,
  factorType: Schema.String,
  provider: Schema.String,
  status: Schema.String,
  created: Schema.optional(Schema.NullOr(Schema.String)),
  lastUpdated: Schema.optional(Schema.NullOr(Schema.String)),
});

export type OktaFactor = typeof OktaFactor.Type;

export const OktaRole = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  label: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  assignmentType: Schema.optional(Schema.NullOr(Schema.String)),
});

export type OktaRole = typeof OktaRole.Type;

export const OktaApp = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  label: Schema.String,
  status: Schema.String,
  signOnMode: Schema.optional(Schema.NullOr(Schema.String)),
  created: Schema.optional(Schema.NullOr(Schema.String)),
  lastUpdated: Schema.optional(Schema.NullOr(Schema.String)),
});

export type OktaApp = typeof OktaApp.Type;

/** One page of a list, with the cursor of the next page from Okta's `Link` header. */
export interface OktaPage<A> {
  readonly items: readonly A[];
  readonly after: string | null;
}

export interface OktaClient {
  /** `search` is Okta's user search expression, such as `status eq "ACTIVE"`. */
  readonly listUsers: (input: {
    readonly search?: string | undefined;
    readonly after?: string | undefined;
    readonly limit?: number | undefined;
  }) => Promise<OktaPage<OktaUser>>;
  /** By id or login; null when there is none. */
  readonly getUser: (user: string) => Promise<OktaUser | null>;
  readonly listFactors: (userId: string) => Promise<readonly OktaFactor[]>;
  readonly listUserRoles: (userId: string) => Promise<readonly OktaRole[]>;
  /** The ids of the users who hold an admin role, directly or through a group. */
  readonly listAdminUserIds: () => Promise<readonly string[]>;
  readonly listApps: (input: {
    readonly after?: string | undefined;
    readonly limit?: number | undefined;
  }) => Promise<OktaPage<OktaApp>>;
}

/**
 * Okta refused the token: the connection needs a reconnect. Named `ReconnectRequired`, as
 * `@comp/integrations` names a lost grant, so the gateway tells the agent to connect again.
 */
export class OktaSignedOut extends Schema.TaggedError<OktaSignedOut>()("OktaSignedOut", {
  message: Schema.String,
}) {
  override readonly name = "ReconnectRequired";
}

/** Okta failed in another way, or the token lacks a permission. Carries the status only. */
export class OktaUnavailable extends Schema.TaggedError<OktaUnavailable>()("OktaUnavailable", {
  status: Schema.Number,
}) {
  override get message() {
    return `Okta answered ${this.status}`;
  }
}

/** `/api/v1/iam/assignees/users`: its next page is in the body's `_links`. */
const AdminAssignees = Schema.Struct({
  value: Schema.Array(Schema.Struct({ id: Schema.String })),
  links: Schema.optional(
    Schema.Struct({ next: Schema.optional(Schema.Struct({ href: Schema.String })) }),
  ),
}).pipe(Schema.encodeKeys({ links: "_links" }));

interface AdminPage {
  readonly value: typeof AdminAssignees.Type;
  readonly after: string | null;
}

/** At most this many pages of admins per call. */
const MAX_PAGES = 10;

const clamp = (value: number | undefined, fallback: number, max: number) =>
  Math.min(Math.max(Math.trunc(value ?? fallback), 1), max);

/** The `after` cursor of the `rel="next"` link, or null. */
export function nextAfter(link: string | null): string | null {
  if (!link) return null;

  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);

    if (match?.[1]) {
      try {
        return new URL(match[1]).searchParams.get("after");
      } catch {
        return null;
      }
    }
  }

  return null;
}

export function createOktaClient(deps: {
  readonly domain: string;
  readonly token: string;
  readonly fetch?: FetchFn | undefined;
}): OktaClient {
  const host = oktaHost(deps.domain);

  if (!host) throw new Error("Not an Okta domain.");

  const fetchFn = deps.fetch ?? fetch;
  const base = `https://${host}`;

  const request = async (path: string, query: Record<string, string | undefined> = {}) => {
    const url = new URL(path, base);

    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }

    const response = await fetchFn(url, {
      headers: { authorization: `SSWS ${deps.token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });

    if (response.status === 401) throw new OktaSignedOut({ message: "Okta signed out" });

    return response;
  };

  const get = async <A, I>(
    schema: Schema.Codec<A, I>,
    path: string,
    query: Record<string, string | undefined> = {},
  ): Promise<{ readonly value: A; readonly after: string | null } | null> => {
    const response = await request(path, query);

    if (response.status === 404) return null;

    if (!response.ok) throw new OktaUnavailable({ status: response.status });

    return {
      value: Schema.decodeUnknownSync(schema)(await response.json()),
      after: nextAfter(response.headers.get("link")),
    };
  };

  return {
    listUsers: async (input) => {
      const page = await get(Schema.Array(OktaUser), "/api/v1/users", {
        search: input.search,
        after: input.after,
        limit: String(clamp(input.limit, 100, 200)),
      });

      return { items: page?.value ?? [], after: page?.after ?? null };
    },
    getUser: async (user) =>
      (await get(OktaUser, `/api/v1/users/${encodeURIComponent(user)}`))?.value ?? null,
    listFactors: async (userId) =>
      (await get(Schema.Array(OktaFactor), `/api/v1/users/${encodeURIComponent(userId)}/factors`))
        ?.value ?? [],
    listUserRoles: async (userId) =>
      (await get(Schema.Array(OktaRole), `/api/v1/users/${encodeURIComponent(userId)}/roles`))
        ?.value ?? [],
    listAdminUserIds: async () => {
      const ids: string[] = [];
      let after: string | null = null;

      for (let page = 0; page < MAX_PAGES; page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor.
        const answer: AdminPage | null = await get(AdminAssignees, "/api/v1/iam/assignees/users", {
          limit: "100",
          after: after ?? undefined,
        });

        ids.push(...(answer?.value.value.map((assignee) => assignee.id) ?? []));

        const href: string | undefined = answer?.value.links?.next?.href;
        after = (href ? nextAfter(`<${href}>; rel="next"`) : null) ?? answer?.after ?? null;

        if (!after) break;
      }

      return [...new Set(ids)];
    },
    listApps: async (input) => {
      const page = await get(Schema.Array(OktaApp), "/api/v1/apps", {
        after: input.after,
        limit: String(clamp(input.limit, 100, 200)),
      });

      return { items: page?.value ?? [], after: page?.after ?? null };
    },
  };
}
