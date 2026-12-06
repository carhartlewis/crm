import { Effect, Option, Schema } from "effect";
import type { AgentTool, ToolArguments } from "../../domains/comp-tools/agent-tool.ts";
import type { GoogleAdminClient, GoogleUser } from "./client.ts";

/**
 * The `google-workspace` native tools (spec 9.1.4): reads of the directory, each with
 * `readOnlyHint: true`. The gateway names them `<connection key>__<tool>`. Answers carry only what
 * a compliance check needs: no phone numbers, addresses or recovery details.
 */

const ListUsersInput = Schema.Struct({
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  page_token: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});

const UserInput = Schema.Struct({
  user: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320)),
});

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const text = <A>(value: A) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const invalid = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message }],
});

/**
 * One client call. A rejection is a defect that carries the client's own error, so the gateway
 * still sees a lost grant (`ReconnectRequired`) and reports the rest as a failed call.
 */
const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error }).pipe(
    Effect.catch((error) => Effect.die(error)),
  );

/** A user as the tools answer it: who, their state, and their 2-step verification. */
function userView(user: GoogleUser) {
  return {
    id: user.id,
    email: user.primaryEmail,
    name: user.name?.fullName ?? null,
    suspended: user.suspended === true,
    archived: user.archived === true,
    super_admin: user.isAdmin === true,
    delegated_admin: user.isDelegatedAdmin === true,
    two_step_enrolled: user.isEnrolledIn2Sv === true,
    two_step_enforced: user.isEnforcedIn2Sv === true,
    org_unit: user.orgUnitPath ?? null,
    last_login_at: user.lastLoginTime ?? null,
    created_at: user.creationTime ?? null,
  };
}

export function googleWorkspaceTools(client: GoogleAdminClient): readonly AgentTool[] {
  return [
    {
      tool: {
        name: "list_users",
        description:
          "Lists the company's Google Workspace users with their 2-step verification state (enrolled, enforced), admin flags, suspension and last sign-in. `query` uses Google's user search syntax, such as `isEnrolledIn2Sv=false` or `email:ana*`. Pass `page_token` from the last answer for the next page.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Google user search, optional." },
            page_token: { type: "string", description: "The next_page_token of the last answer." },
          },
        },
        annotations: read,
      },
      call: (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(ListUsersInput)(args));

        if (!input) return Effect.succeed(invalid("query and page_token must be text."));

        return Effect.map(
          call(() => client.listUsers({ query: input.query, pageToken: input.page_token })),
          (page) => text({ users: page.users.map(userView), next_page_token: page.nextPageToken }),
        );
      },
    },
    {
      tool: {
        name: "list_admin_roles",
        description:
          "Lists the Google Workspace admin roles, each with the ids and emails of the users who hold it.",
        inputSchema: { type: "object", properties: {} },
        annotations: read,
      },
      call: Effect.fnUntraced(function* () {
        const [roles, assignments] = yield* Effect.all(
          [call(() => client.listRoles()), call(() => client.listRoleAssignments({}))],
          { concurrency: "unbounded" },
        );

        const holders = new Map<string, string[]>();

        for (const assignment of assignments) {
          holders.set(assignment.roleId, [
            ...(holders.get(assignment.roleId) ?? []),
            assignment.assignedTo,
          ]);
        }

        const ids = [...new Set(assignments.map((assignment) => assignment.assignedTo))];

        const users = yield* Effect.forEach(ids, (id) => call(() => client.getUser(id)), {
          concurrency: "unbounded",
        });

        const emails = new Map(
          users.flatMap((user) => (user ? [[user.id, user.primaryEmail]] : [])),
        );

        return text({
          roles: roles.map((role) => ({
            id: role.roleId,
            name: role.roleName,
            super_admin: role.isSuperAdminRole === true,
            system: role.isSystemRole === true,
            holders: (holders.get(role.roleId) ?? []).map((id) => ({
              id,
              email: emails.get(id) ?? null,
            })),
          })),
        });
      }),
    },
    {
      tool: {
        name: "get_user_admin_roles",
        description:
          "The admin roles one Google Workspace user holds, by their email or id, with their 2-step verification state.",
        inputSchema: {
          type: "object",
          properties: { user: { type: "string", description: "The user's email or id." } },
          required: ["user"],
        },
        annotations: read,
      },
      call: Effect.fnUntraced(function* (args: ToolArguments) {
        const input = Option.getOrNull(Schema.decodeUnknownOption(UserInput)(args));

        if (!input) return invalid("user is the user's email or id.");

        const user = yield* call(() => client.getUser(input.user));

        if (!user) return invalid(`No Google Workspace user is ${input.user}.`);

        const [roles, assignments] = yield* Effect.all(
          [
            call(() => client.listRoles()),
            call(() => client.listRoleAssignments({ userKey: user.id })),
          ],
          { concurrency: "unbounded" },
        );

        const names = new Map(roles.map((role) => [role.roleId, role]));

        return text({
          user: userView(user),
          roles: assignments.map((assignment) => ({
            id: assignment.roleId,
            name: names.get(assignment.roleId)?.roleName ?? null,
            super_admin: names.get(assignment.roleId)?.isSuperAdminRole === true,
            scope: assignment.scopeType ?? null,
          })),
        });
      }),
    },
  ];
}
