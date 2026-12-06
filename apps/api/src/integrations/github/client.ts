import type { FetchFn } from "@comp/integrations/oauth-client";
import { Schema } from "effect";
import { isGithubLogin } from "../../domains/scans/scan-targets.ts";

/**
 * The GitHub REST API, read-only (spec 9.1.1, phase 3): the organization's settings, its members
 * and their two-factor state, its repositories, and the protection of their branches. The
 * connection holds a fine-grained read-only token of one organization. The client calls only
 * `api.github.com`, and every path part is checked or encoded.
 */

const API = "https://api.github.com";

const REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;

/** A repository name within the organization. */
export const isRepositoryName = (value: string) =>
  REPOSITORY.test(value) && value !== "." && value !== "..";

/** A branch name: no control characters, no `..`, at most 255 characters. */
export const isBranchName = (value: string) =>
  value.length > 0 &&
  value.length <= 255 &&
  !value.includes("..") &&
  // oxlint-disable-next-line no-control-regex -- refuses control characters.
  !/[\u0000-\u001f\u007f\s~^:?*[\\]/.test(value);

export const GithubOrganization = Schema.Struct({
  login: Schema.String,
  id: Schema.Number,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  two_factor_requirement_enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
  default_repository_permission: Schema.optional(Schema.NullOr(Schema.String)),
  members_can_create_public_repositories: Schema.optional(Schema.NullOr(Schema.Boolean)),
  members_can_create_repositories: Schema.optional(Schema.NullOr(Schema.Boolean)),
  web_commit_signoff_required: Schema.optional(Schema.NullOr(Schema.Boolean)),
  public_repos: Schema.optional(Schema.Number),
  total_private_repos: Schema.optional(Schema.NullOr(Schema.Number)),
});

export type GithubOrganization = typeof GithubOrganization.Type;

export const GithubMember = Schema.Struct({
  login: Schema.String,
  id: Schema.Number,
  type: Schema.optional(Schema.String),
  site_admin: Schema.optional(Schema.Boolean),
});

export type GithubMember = typeof GithubMember.Type;

export const GithubRepository = Schema.Struct({
  name: Schema.String,
  full_name: Schema.String,
  private: Schema.Boolean,
  visibility: Schema.optional(Schema.String),
  archived: Schema.optional(Schema.Boolean),
  fork: Schema.optional(Schema.Boolean),
  default_branch: Schema.optional(Schema.NullOr(Schema.String)),
  pushed_at: Schema.optional(Schema.NullOr(Schema.String)),
});

export type GithubRepository = typeof GithubRepository.Type;

const Enabled = Schema.optional(Schema.NullOr(Schema.Struct({ enabled: Schema.Boolean })));

export const GithubBranchProtection = Schema.Struct({
  required_pull_request_reviews: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        required_approving_review_count: Schema.optional(Schema.Number),
        dismiss_stale_reviews: Schema.optional(Schema.Boolean),
        require_code_owner_reviews: Schema.optional(Schema.Boolean),
        require_last_push_approval: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  required_status_checks: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        strict: Schema.optional(Schema.Boolean),
        contexts: Schema.optional(Schema.Array(Schema.String)),
      }),
    ),
  ),
  enforce_admins: Enabled,
  required_signatures: Enabled,
  required_linear_history: Enabled,
  allow_force_pushes: Enabled,
  allow_deletions: Enabled,
});

export type GithubBranchProtection = typeof GithubBranchProtection.Type;

export const GithubBranchRule = Schema.Struct({
  type: Schema.String,
  ruleset_id: Schema.optional(Schema.Number),
  ruleset_source: Schema.optional(Schema.String),
});

export type GithubBranchRule = typeof GithubBranchRule.Type;

/** One page of a list; `nextPage` is null on the last. */
export interface GithubPage<A> {
  readonly items: readonly A[];
  readonly nextPage: number | null;
}

export type MemberFilter = "all" | "2fa_disabled";

export type MemberRole = "all" | "admin" | "member";

export interface GithubClient {
  readonly organization: () => Promise<GithubOrganization | null>;
  readonly listMembers: (input: {
    readonly filter: MemberFilter;
    readonly role: MemberRole;
    readonly page: number;
  }) => Promise<GithubPage<GithubMember>>;
  readonly listRepositories: (input: {
    readonly page: number;
  }) => Promise<GithubPage<GithubRepository>>;
  readonly repository: (name: string) => Promise<GithubRepository | null>;
  /** Classic branch protection; null when the branch has none. */
  readonly branchProtection: (
    repository: string,
    branch: string,
  ) => Promise<GithubBranchProtection | null>;
  /** The rules of every ruleset that applies to the branch. */
  readonly branchRules: (
    repository: string,
    branch: string,
  ) => Promise<readonly GithubBranchRule[]>;
}

/**
 * GitHub refused the token: the connection needs a reconnect. Named `ReconnectRequired`, as
 * `@comp/integrations` names a lost grant, so the gateway tells the agent to connect again.
 */
export class GithubSignedOut extends Schema.TaggedError<GithubSignedOut>()("GithubSignedOut", {
  message: Schema.String,
}) {
  override readonly name = "ReconnectRequired";
}

/** GitHub failed in another way, or the token lacks a permission. Carries the status only. */
export class GithubUnavailable extends Schema.TaggedError<GithubUnavailable>()(
  "GithubUnavailable",
  { status: Schema.Number },
) {
  override get message() {
    return `GitHub answered ${this.status}`;
  }
}

const PER_PAGE = 100;

/** Whether GitHub's `Link` header names a next page. */
const hasNext = (link: string | null) => link !== null && /rel="next"/.test(link);

/** A branch as a path: each part encoded; a name that is not a branch finds nothing. */
function branchPath(branch: string) {
  if (!isBranchName(branch)) throw new GithubUnavailable({ status: 404 });

  return branch.split("/").map(encodeURIComponent).join("/");
}

const page = <A>(
  answer: { readonly value: readonly A[]; readonly next: boolean } | null,
  current: number,
): GithubPage<A> => ({
  items: answer?.value ?? [],
  nextPage: answer?.next ? current + 1 : null,
});

const pageNumber = (value: number) => Math.min(Math.max(Math.trunc(value), 1), 1000);

export function createGithubClient(deps: {
  readonly organization: string;
  readonly token: string;
  readonly fetch?: FetchFn | undefined;
}): GithubClient {
  if (!isGithubLogin(deps.organization)) throw new Error("Not a GitHub organization name.");

  const fetchFn = deps.fetch ?? fetch;
  const org = encodeURIComponent(deps.organization);

  const repo = (name: string) => {
    if (!isRepositoryName(name)) throw new GithubUnavailable({ status: 404 });

    return `/repos/${org}/${encodeURIComponent(name)}`;
  };

  const get = async <A, I>(
    schema: Schema.Codec<A, I>,
    path: string,
    query: Record<string, string> = {},
  ): Promise<{ value: A; next: boolean } | null> => {
    const url = new URL(path, API);

    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    const response = await fetchFn(url, {
      headers: {
        authorization: `Bearer ${deps.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "Comp AI",
      },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });

    if (response.status === 401) throw new GithubSignedOut({ message: "GitHub signed out" });

    if (response.status === 404) return null;

    if (!response.ok) throw new GithubUnavailable({ status: response.status });

    return {
      value: Schema.decodeUnknownSync(schema)(await response.json()),
      next: hasNext(response.headers.get("link")),
    };
  };

  return {
    organization: async () => (await get(GithubOrganization, `/orgs/${org}`))?.value ?? null,
    listMembers: async (input) => {
      const current = pageNumber(input.page);

      return page(
        await get(Schema.Array(GithubMember), `/orgs/${org}/members`, {
          filter: input.filter,
          role: input.role,
          per_page: String(PER_PAGE),
          page: String(current),
        }),
        current,
      );
    },
    listRepositories: async (input) => {
      const current = pageNumber(input.page);

      return page(
        await get(Schema.Array(GithubRepository), `/orgs/${org}/repos`, {
          type: "all",
          sort: "full_name",
          per_page: String(PER_PAGE),
          page: String(current),
        }),
        current,
      );
    },
    repository: async (name) => (await get(GithubRepository, repo(name)))?.value ?? null,
    branchProtection: async (repository, branch) =>
      (
        await get(
          GithubBranchProtection,
          `${repo(repository)}/branches/${branchPath(branch)}/protection`,
        )
      )?.value ?? null,
    branchRules: async (repository, branch) =>
      (
        await get(
          Schema.Array(GithubBranchRule),
          `${repo(repository)}/rules/branches/${branchPath(branch)}`,
        )
      )?.value ?? [],
  };
}
