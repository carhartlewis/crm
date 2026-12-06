import { Effect, Option, Schema } from "effect";
import type { AgentTool } from "../../domains/comp-tools/agent-tool.ts";
import { type OktaClient, type OktaUser, OktaUnavailable } from "./client.ts";

/**
 * The `okta` native tools (spec 9.1.4, phase 3): reads of the Okta directory, each with
 * `readOnlyHint: true`. The gateway names them `<connection key>__<tool>`. Answers carry only what
 * a compliance check needs: who, their state, their MFA factors and admin roles, and the apps. No
 * phone numbers, addresses, recovery questions or factor secrets.
 */

const ListUsersInput = Schema.Struct({
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  after: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});

const UserInput = Schema.Struct({
  user: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320)),
});

const PageInput = Schema.Struct({
  after: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});

/** The most admins `list_admin_roles` reads the roles of. */
export const MAX_ADMINS = 200;

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const text = <A>(value: A) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const invalid = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message }],
});

type Result = ReturnType<typeof text> | ReturnType<typeof invalid>;

/** One client call; its rejection stays the client's own error. */
const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/**
 * A refused permission is the tool's answer; another failure is a defect that carries the
 * client's error, so the gateway still sees a lost grant (`ReconnectRequired`).
 */
const guarded = (work: Effect.Effect<Result, unknown>) =>
  work.pipe(
    Effect.catch((error) =>
      error instanceof OktaUnavailable && error.status === 403
        ? Effect.succeed(
            invalid(
              "Okta refused this read: the connection's API token needs a read-only administrator role.",
            ),
          )
        : Effect.die(error),
    ),
  );

const answer = <A>(work: Effect.Effect<A, unknown>) => guarded(Effect.map(work, text));

/** A user as the tools answer it. */
function userView(user: OktaUser) {
  const name = [user.profile.firstName, user.profile.lastName].filter(Boolean).join(" ");

  return {
    id: user.id,
    login: user.profile.login,
    email: user.profile.email ?? null,
    name: name || null,
    status: user.status,
    created_at: user.created ?? null,
    activated_at: user.activated ?? null,
    last_login_at: user.lastLogin ?? null,
    password_changed_at: user.passwordChanged ?? null,
  };
}

export function oktaTools(client: OktaClient): readonly AgentTool[] {
  return [
    {
      tool: {
        name: "list_users",
        description:
          'Lists the company\'s Okta users with their status (ACTIVE, SUSPENDED, DEPROVISIONED and the others), last sign-in and password change. `search` uses Okta\'s search syntax, such as `status eq "ACTIVE"` or `profile.email sw "ana"`. Pass `after` from the last answer for the next page.',
        inputSchema: {
          type: "object",
          properties: {
            search: { type: "string", description: "Okta user search, optional." },
            after: { type: "string", description: "The next_after of the last answer." },
          },
        },
        annotations: read,
      },
      call: (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(ListUsersInput)(args));

        if (!input) return Effect.succeed(invalid("search and after must be text."));

        return answer(
          Effect.map(
            call(() => client.listUsers({ search: input.search, after: input.after })),
            (page) => ({ users: page.items.map(userView), next_after: page.after }),
          ),
        );
      },
    },
    {
      tool: {
        name: "get_user_mfa_factors",
        description:
          "The MFA factors one Okta user has enrolled, by their login, email or id: each factor's type (push, TOTP, WebAuthn, SMS and the others), provider and status.",
        inputSchema: {
          type: "object",
          properties: { user: { type: "string", description: "The user's login, email or id." } },
          required: ["user"],
        },
        annotations: read,
      },
      call: (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(UserInput)(args));

        if (!input) return Effect.succeed(invalid("user is the user's login, email or id."));

        return guarded(
          Effect.gen(function* () {
            const user = yield* call(() => client.getUser(input.user));

            if (!user) return invalid(`No Okta user is ${input.user}.`);

            const factors = yield* call(() => client.listFactors(user.id));

            return text({
              user: userView(user),
              factors: factors.map((factor) => ({
                id: factor.id,
                type: factor.factorType,
                provider: factor.provider,
                status: factor.status,
                created_at: factor.created ?? null,
              })),
            });
          }),
        );
      },
    },
    {
      tool: {
        name: "list_admin_roles",
        description:
          "Lists the Okta users who hold an admin role, directly or through a group, each with their roles (such as SUPER_ADMIN, ORG_ADMIN, APP_ADMIN) and status.",
        inputSchema: { type: "object", properties: {} },
        annotations: read,
      },
      call: () =>
        answer(
          Effect.gen(function* () {
            const ids = yield* call(() => client.listAdminUserIds());
            const shown = ids.slice(0, MAX_ADMINS);

            const admins = yield* Effect.forEach(
              shown,
              Effect.fnUntraced(function* (id: string) {
                const [user, roles] = yield* Effect.all(
                  [call(() => client.getUser(id)), call(() => client.listUserRoles(id))],
                  { concurrency: "unbounded" },
                );

                return {
                  user: user ? userView(user) : { id },
                  roles: roles.map((role) => ({
                    type: role.type,
                    label: role.label ?? null,
                    status: role.status ?? null,
                    assigned_through: role.assignmentType ?? null,
                  })),
                };
              }),
              { concurrency: "unbounded" },
            );

            return { admins, more: ids.length > shown.length };
          }),
        ),
    },
    {
      tool: {
        name: "list_apps",
        description:
          "Lists the apps in Okta with their status and sign-on mode (SAML, OpenID Connect, bookmark and the others). Pass `after` from the last answer for the next page.",
        inputSchema: {
          type: "object",
          properties: {
            after: { type: "string", description: "The next_after of the last answer." },
          },
        },
        annotations: read,
      },
      call: (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(PageInput)(args));

        if (!input) return Effect.succeed(invalid("after must be text."));

        return answer(
          Effect.map(
            call(() => client.listApps({ after: input.after })),
            (page) => ({
              apps: page.items.map((app) => ({
                id: app.id,
                name: app.name,
                label: app.label,
                status: app.status,
                sign_on_mode: app.signOnMode ?? null,
                created_at: app.created ?? null,
              })),
              next_after: page.after,
            }),
          ),
        );
      },
    },
  ];
}
