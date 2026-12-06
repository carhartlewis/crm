import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  createGithubClient,
  type GithubClient,
  GithubUnavailable,
  isBranchName,
  isRepositoryName,
} from "./client.ts";
import { githubTools } from "./tools.ts";

const repositories = [
  {
    name: "api",
    full_name: "acme/api",
    private: true,
    visibility: "private",
    default_branch: "main",
    pushed_at: "2026-12-01T09:00:00Z",
  },
  { name: "site", full_name: "acme/site", private: false, archived: true },
];

const fakeClient = (overrides: Partial<GithubClient> = {}): GithubClient => ({
  organization: async () => ({
    login: "acme",
    id: 1,
    two_factor_requirement_enabled: true,
    default_repository_permission: "read",
  }),
  listMembers: async ({ filter }) => ({
    items:
      filter === "2fa_disabled"
        ? [{ login: "bo", id: 2, type: "User" }]
        : [
            { login: "ana", id: 1, type: "User" },
            { login: "bo", id: 2, type: "User" },
          ],
    nextPage: filter === "all" ? 2 : null,
  }),
  listRepositories: async () => ({ items: repositories, nextPage: null }),
  repository: async (name) => repositories.find((repository) => repository.name === name) ?? null,
  branchProtection: async (repository) =>
    repository === "api"
      ? {
          required_pull_request_reviews: { required_approving_review_count: 2 },
          enforce_admins: { enabled: true },
          allow_force_pushes: { enabled: false },
        }
      : null,
  branchRules: async () => [],
  ...overrides,
});

const json = async (
  client: GithubClient,
  name: string,
  args: Readonly<Record<string, string>> = {},
) => {
  const tool = githubTools(client).find((entry) => entry.tool.name === name);

  if (!tool) throw new Error(`No tool ${name}`);

  const result = await Effect.runPromise(tool.call(args));
  const [part] = result.content;

  return { error: result.isError === true, body: part?.type === "text" ? part.text : "" };
};

describe("GitHub tools (spec 9.1.4, phase 3)", () => {
  test("every tool is a read", () => {
    for (const entry of githubTools(fakeClient())) {
      expect(entry.tool.annotations?.readOnlyHint).toBe(true);
      expect(entry.tool.annotations?.destructiveHint).toBe(false);
    }
  });

  test("get_organization answers whether two-factor authentication is required", async () => {
    expect(JSON.parse((await json(fakeClient(), "get_organization")).body)).toMatchObject({
      login: "acme",
      two_factor_required: true,
      default_repository_permission: "read",
    });
  });

  test("list_members answers members, and those without two-factor authentication", async () => {
    expect(JSON.parse((await json(fakeClient(), "list_members")).body)).toEqual({
      members: [
        { login: "ana", id: 1, type: "User", two_factor_enabled: null },
        { login: "bo", id: 2, type: "User", two_factor_enabled: null },
      ],
      next_page: 2,
    });
    expect(
      JSON.parse((await json(fakeClient(), "list_members", { two_factor: "disabled" })).body),
    ).toEqual({
      members: [{ login: "bo", id: 2, type: "User", two_factor_enabled: false }],
      next_page: null,
    });

    const notOwner = fakeClient({
      listMembers: async () => {
        throw new GithubUnavailable({ status: 403 });
      },
    });

    const refused = await json(notOwner, "list_members", { two_factor: "disabled" });

    expect(refused.error).toBe(true);
    expect(refused.body).toContain("organization owner");
    expect(await json(fakeClient(), "list_members", { role: "root" })).toMatchObject({
      error: true,
    });
  });

  test("list_repositories answers visibility and state", async () => {
    expect(JSON.parse((await json(fakeClient(), "list_repositories")).body).repositories).toEqual([
      expect.objectContaining({ name: "api", visibility: "private", default_branch: "main" }),
      expect.objectContaining({ name: "site", visibility: "public", archived: true }),
    ]);
  });

  test("get_branch_protection reads the default branch's protection and rules", async () => {
    expect(
      JSON.parse((await json(fakeClient(), "get_branch_protection", { repository: "api" })).body),
    ).toMatchObject({
      repository: "acme/api",
      branch: "main",
      protected: true,
      protection: {
        required_reviews: { approvals: 2 },
        enforce_admins: true,
        allow_force_pushes: false,
      },
    });
    expect(
      JSON.parse(
        (await json(fakeClient(), "get_branch_protection", { repository: "site", branch: "dev" }))
          .body,
      ),
    ).toMatchObject({ branch: "dev", protected: false, protection: null });
    expect(
      await json(fakeClient(), "get_branch_protection", { repository: "../../user" }),
    ).toMatchObject({ error: true });
    expect(
      await json(fakeClient(), "get_branch_protection", { repository: "api", branch: "a..b" }),
    ).toMatchObject({ error: true });
  });
});

describe("the GitHub client", () => {
  test("only names it can encode reach the path", () => {
    expect(isRepositoryName("api.v2")).toBe(true);
    expect(isRepositoryName("..")).toBe(false);
    expect(isRepositoryName("a/b")).toBe(false);
    expect(isBranchName("release/2026")).toBe(true);
    expect(isBranchName("a b")).toBe(false);
    expect(() => createGithubClient({ organization: "a/b", token: "t" })).toThrow();
  });

  test("it calls api.github.com with the token, pages by the link, and maps a refused token", async () => {
    const seen: string[] = [];

    const client = createGithubClient({
      organization: "acme",
      token: "gh-token",
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));

        seen.push(`${new Headers(init?.headers).get("authorization")} ${url.host}${url.pathname}`);

        if (url.pathname.endsWith("/protection")) return new Response("", { status: 404 });

        if (url.pathname === "/orgs/acme") return new Response("", { status: 401 });

        return Response.json(repositories, {
          headers: { link: '<https://api.github.com/organizations/1/repos?page=2>; rel="next"' },
        });
      },
    });

    expect(await client.listRepositories({ page: 1 })).toMatchObject({ nextPage: 2 });
    expect(await client.branchProtection("api", "release/2026")).toBeNull();
    await expect(client.organization()).rejects.toMatchObject({ name: "ReconnectRequired" });
    expect(seen).toEqual([
      "Bearer gh-token api.github.com/orgs/acme/repos",
      "Bearer gh-token api.github.com/repos/acme/api/branches/release/2026/protection",
      "Bearer gh-token api.github.com/orgs/acme",
    ]);
  });
});
