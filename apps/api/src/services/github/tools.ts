import type { LocalTool } from "@comp/integrations/gateway";
import { Option, Schema } from "effect";
import {
  type GithubBranchProtection,
  type GithubClient,
  type GithubRepository,
  GithubUnavailable,
  isBranchName,
  isRepositoryName,
} from "./client.ts";

/**
 * The `github` native tools (spec 9.1.4, phase 3): reads of the connected organization, each with
 * `readOnlyHint: true`. The gateway names them `<connection key>__<tool>`. Answers carry only what
 * a compliance check needs: settings, members and their two-factor state, repositories and the
 * protection of their branches. No code, no secrets, no emails.
 */

const MembersInput = Schema.Struct({
  two_factor: Schema.optional(Schema.Literals(["all", "disabled"])),
  role: Schema.optional(Schema.Literals(["all", "admin", "member"])),
  page: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
});

const PageInput = Schema.Struct({
  page: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
});

const ProtectionInput = Schema.Struct({
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  branch: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))),
});

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const text = <A>(value: A) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const invalid = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message }],
});

type Result = ReturnType<typeof text> | ReturnType<typeof invalid>;

/** A refused permission is the tool's answer; another failure is thrown. */
async function guarded(refused: string, work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GithubUnavailable && error.status === 403) return invalid(refused);

    throw error;
  }
}

const TOKEN_REFUSED =
  "GitHub refused this read: the connection's token needs read access to the organization's members, administration and metadata.";

function repositoryView(repository: GithubRepository) {
  return {
    name: repository.name,
    full_name: repository.full_name,
    private: repository.private,
    visibility: repository.visibility ?? (repository.private ? "private" : "public"),
    archived: repository.archived === true,
    fork: repository.fork === true,
    default_branch: repository.default_branch ?? null,
    pushed_at: repository.pushed_at ?? null,
  };
}

const enabled = (setting: { readonly enabled: boolean } | null | undefined) =>
  setting?.enabled === true;

function protectionView(protection: GithubBranchProtection) {
  const reviews = protection.required_pull_request_reviews;
  const checks = protection.required_status_checks;

  return {
    required_reviews: reviews
      ? {
          approvals: reviews.required_approving_review_count ?? 0,
          dismiss_stale_reviews: reviews.dismiss_stale_reviews === true,
          code_owner_reviews: reviews.require_code_owner_reviews === true,
          last_push_approval: reviews.require_last_push_approval === true,
        }
      : null,
    required_status_checks: checks
      ? { strict: checks.strict === true, contexts: checks.contexts ?? [] }
      : null,
    enforce_admins: enabled(protection.enforce_admins),
    required_signatures: enabled(protection.required_signatures),
    linear_history: enabled(protection.required_linear_history),
    allow_force_pushes: enabled(protection.allow_force_pushes),
    allow_deletions: enabled(protection.allow_deletions),
  };
}

export function githubTools(client: GithubClient): readonly LocalTool[] {
  return [
    {
      tool: {
        name: "get_organization",
        description:
          "The GitHub organization's security settings: whether two-factor authentication is required for members, the default repository permission, who can create repositories, and whether web commits need a sign-off.",
        inputSchema: { type: "object", properties: {} },
        annotations: read,
      },
      call: async () =>
        guarded(TOKEN_REFUSED, async () => {
          const org = await client.organization();

          if (!org) return invalid("GitHub does not show this organization to the token.");

          return text({
            login: org.login,
            name: org.name ?? null,
            two_factor_required: org.two_factor_requirement_enabled ?? null,
            default_repository_permission: org.default_repository_permission ?? null,
            members_can_create_repositories: org.members_can_create_repositories ?? null,
            members_can_create_public_repositories:
              org.members_can_create_public_repositories ?? null,
            web_commit_signoff_required: org.web_commit_signoff_required ?? null,
          });
        }),
    },
    {
      tool: {
        name: "list_members",
        description:
          "Lists the organization's members. `two_factor: disabled` lists only members without two-factor authentication (GitHub answers it to organization owners' tokens only). `role` picks admins or members. Pass `page` from the last answer's next_page for more.",
        inputSchema: {
          type: "object",
          properties: {
            two_factor: { type: "string", enum: ["all", "disabled"] },
            role: { type: "string", enum: ["all", "admin", "member"] },
            page: { type: "integer", minimum: 1 },
          },
        },
        annotations: read,
      },
      call: async (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(MembersInput)(args));

        if (!input)
          return invalid(
            "two_factor is all or disabled, role is all, admin or member, page is 1 or more.",
          );

        const twoFactor = input.two_factor ?? "all";

        return guarded(
          twoFactor === "disabled"
            ? "GitHub shows members without two-factor authentication only to an organization owner's token."
            : TOKEN_REFUSED,
          async () => {
            const page = await client.listMembers({
              filter: twoFactor === "disabled" ? "2fa_disabled" : "all",
              role: input.role ?? "all",
              page: input.page ?? 1,
            });

            return text({
              members: page.items.map((member) => ({
                login: member.login,
                id: member.id,
                type: member.type ?? null,
                // Known only for the members GitHub lists as without two-factor authentication.
                two_factor_enabled: twoFactor === "disabled" ? false : null,
              })),
              next_page: page.nextPage,
            });
          },
        );
      },
    },
    {
      tool: {
        name: "list_repositories",
        description:
          "Lists the organization's repositories with their visibility, default branch, archived and fork state, and last push. Pass `page` from the last answer's next_page for more.",
        inputSchema: {
          type: "object",
          properties: { page: { type: "integer", minimum: 1 } },
        },
        annotations: read,
      },
      call: async (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(PageInput)(args));

        if (!input) return invalid("page is 1 or more.");

        return guarded(TOKEN_REFUSED, async () => {
          const page = await client.listRepositories({ page: input.page ?? 1 });

          return text({ repositories: page.items.map(repositoryView), next_page: page.nextPage });
        });
      },
    },
    {
      tool: {
        name: "get_branch_protection",
        description:
          "The protection of one branch of a repository (its default branch when `branch` is left out): required reviews and status checks, whether admins are held to them, signed commits, force pushes and deletions, and the ruleset rules that apply.",
        inputSchema: {
          type: "object",
          properties: {
            repository: { type: "string", description: "The repository's name, without the org." },
            branch: { type: "string", description: "The branch; the default branch if left out." },
          },
          required: ["repository"],
        },
        annotations: read,
      },
      call: async (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(ProtectionInput)(args));

        if (!input || !isRepositoryName(input.repository))
          return invalid("repository is the repository's name, such as api.");

        if (input.branch !== undefined && !isBranchName(input.branch))
          return invalid("branch is a branch name, such as main.");

        return guarded(TOKEN_REFUSED, async () => {
          const repository = await client.repository(input.repository);

          if (!repository)
            return invalid(`No repository ${input.repository} in this organization.`);

          const branch = input.branch ?? repository.default_branch ?? "main";

          const [protection, rules] = await Promise.all([
            client.branchProtection(repository.name, branch),
            client.branchRules(repository.name, branch),
          ]);

          return text({
            repository: repository.full_name,
            branch,
            protected: protection !== null || rules.length > 0,
            protection: protection ? protectionView(protection) : null,
            rules: rules.map((rule) => ({
              type: rule.type,
              ruleset_id: rule.ruleset_id ?? null,
              source: rule.ruleset_source ?? null,
            })),
          });
        });
      },
    },
  ];
}
