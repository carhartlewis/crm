import type { FetchFn } from "@comp/integrations/oauth-client";
import { Schema } from "effect";

/**
 * The Google Workspace Admin SDK Directory API, read-only (spec 9.1.1): users with their 2-step
 * verification state, admin roles, and who holds them. The connection's tokens come from `token`,
 * which refreshes them; this client never sees the refresh token.
 */

export const GoogleUser = Schema.Struct({
  id: Schema.String,
  primaryEmail: Schema.String,
  name: Schema.optional(Schema.Struct({ fullName: Schema.optional(Schema.String) })),
  isAdmin: Schema.optional(Schema.Boolean),
  isDelegatedAdmin: Schema.optional(Schema.Boolean),
  isEnrolledIn2Sv: Schema.optional(Schema.Boolean),
  isEnforcedIn2Sv: Schema.optional(Schema.Boolean),
  suspended: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  orgUnitPath: Schema.optional(Schema.String),
  lastLoginTime: Schema.optional(Schema.String),
  creationTime: Schema.optional(Schema.String),
});

export type GoogleUser = typeof GoogleUser.Type;

export const GoogleRole = Schema.Struct({
  roleId: Schema.String,
  roleName: Schema.String,
  roleDescription: Schema.optional(Schema.String),
  isSuperAdminRole: Schema.optional(Schema.Boolean),
  isSystemRole: Schema.optional(Schema.Boolean),
});

export type GoogleRole = typeof GoogleRole.Type;

export const GoogleRoleAssignment = Schema.Struct({
  roleAssignmentId: Schema.String,
  roleId: Schema.String,
  /** The user's (or group's) id. */
  assignedTo: Schema.String,
  scopeType: Schema.optional(Schema.String),
  orgUnitId: Schema.optional(Schema.String),
});

export type GoogleRoleAssignment = typeof GoogleRoleAssignment.Type;

export interface GoogleUsersPage {
  readonly users: readonly GoogleUser[];
  readonly nextPageToken: string | null;
}

export interface GoogleAdminClient {
  readonly listUsers: (input: {
    readonly query?: string | undefined;
    readonly pageToken?: string | undefined;
    readonly maxResults?: number | undefined;
  }) => Promise<GoogleUsersPage>;
  readonly getUser: (userKey: string) => Promise<GoogleUser | null>;
  readonly listRoles: () => Promise<readonly GoogleRole[]>;
  readonly listRoleAssignments: (input: {
    readonly userKey?: string | undefined;
  }) => Promise<readonly GoogleRoleAssignment[]>;
}

/**
 * Google refused the token: the connection needs a reconnect. Named `ReconnectRequired`, as
 * `@comp/integrations` names a lost grant, so the gateway tells the agent to connect again.
 */
export class GoogleSignedOut extends Schema.TaggedError<GoogleSignedOut>()("GoogleSignedOut", {
  message: Schema.String,
}) {
  override readonly name = "ReconnectRequired";
}

/** Google failed in another way. Carries the status only, never Google's text. */
export class GoogleUnavailable extends Schema.TaggedError<GoogleUnavailable>()(
  "GoogleUnavailable",
  { status: Schema.Number },
) {
  override get message() {
    return `Google answered ${this.status}`;
  }
}

const UsersAnswer = Schema.Struct({
  users: Schema.optional(Schema.Array(GoogleUser)),
  nextPageToken: Schema.optional(Schema.String),
});

const RolesAnswer = Schema.Struct({
  items: Schema.optional(Schema.Array(GoogleRole)),
  nextPageToken: Schema.optional(Schema.String),
});

const AssignmentsAnswer = Schema.Struct({
  items: Schema.optional(Schema.Array(GoogleRoleAssignment)),
  nextPageToken: Schema.optional(Schema.String),
});

const BASE = "https://admin.googleapis.com/admin/directory/v1";

/** At most this many pages of roles or assignments per call. */
const MAX_PAGES = 10;

/** Every page of a list, at most `MAX_PAGES`. */
async function pages<A>(
  first: URL,
  read: (url: URL) => Promise<{ items: readonly A[]; next: string | null } | null>,
) {
  const items: A[] = [];
  let url: URL | null = first;

  for (let page = 0; url && page < MAX_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's token.
    const answer: { items: readonly A[]; next: string | null } | null = await read(url);

    items.push(...(answer?.items ?? []));

    if (!answer?.next) break;

    url = new URL(first);
    url.searchParams.set("pageToken", answer.next);
  }

  return items;
}

export function createGoogleAdminClient(deps: {
  readonly token: () => Promise<string>;
  readonly fetch?: FetchFn;
}): GoogleAdminClient {
  const fetchFn = deps.fetch ?? fetch;

  const get = async <A, I>(schema: Schema.Codec<A, I>, url: URL): Promise<A | null> => {
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${await deps.token()}`, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });

    if (response.status === 401)
      throw new GoogleSignedOut({ message: "Google Workspace signed out" });

    if (response.status === 404) return null;

    if (!response.ok) throw new GoogleUnavailable({ status: response.status });

    return Schema.decodeUnknownSync(schema)(await response.json());
  };

  return {
    listUsers: async (input) => {
      const url = new URL(`${BASE}/users`);

      url.searchParams.set("customer", "my_customer");
      url.searchParams.set(
        "maxResults",
        String(Math.min(Math.max(input.maxResults ?? 100, 1), 500)),
      );
      url.searchParams.set("orderBy", "email");

      if (input.query) url.searchParams.set("query", input.query);

      if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);

      const answer = await get(UsersAnswer, url);

      return { users: answer?.users ?? [], nextPageToken: answer?.nextPageToken ?? null };
    },
    getUser: (userKey) => get(GoogleUser, new URL(`${BASE}/users/${encodeURIComponent(userKey)}`)),
    listRoles: () =>
      pages(new URL(`${BASE}/customer/my_customer/roles`), async (url) => {
        const answer = await get(RolesAnswer, url);

        return answer && { items: answer.items ?? [], next: answer.nextPageToken ?? null };
      }),
    listRoleAssignments: (input) => {
      const url = new URL(`${BASE}/customer/my_customer/roleassignments`);

      if (input.userKey) url.searchParams.set("userKey", input.userKey);

      return pages(url, async (page) => {
        const answer = await get(AssignmentsAnswer, page);

        return answer && { items: answer.items ?? [], next: answer.nextPageToken ?? null };
      });
    },
  };
}
