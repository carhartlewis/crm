import { NoActiveWorkspace } from "@comp/core/api";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor, GatewayPrincipal } from "./connections.ts";
import { ConnectionStore } from "./connections-store.ts";
import { dieOnUnreadable, makeCredentialReads } from "./credential-reads.ts";

type LinkAnswer = { readonly ok: true } | { readonly ok: false; readonly message: string };

const linkedAnswer: LinkAnswer = { ok: true };

const refused = (message: string): LinkAnswer => ({ ok: false, message });

/**
 * The Slack channel's lookups (`/api/agent/slack`, spec 9.1.1): the bot token of a team's
 * workspace connection, and the member each Slack user linked.
 */
export const makeSlackLookups = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const { opened } = yield* makeCredentialReads;

  /** The bot token of the team's workspace connection, or null. */
  const botToken = Effect.fn("Connections.slack.botToken")(
    function* (teamId: string) {
      const { result: rows } = yield* store.transact((tx) =>
        tx.connectionsByAccount("slack", teamId),
      );

      const row = rows
        .filter((candidate) => candidate.userId === null && candidate.status === "active")
        .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];

      if (!row) return null;

      const credential = yield* opened(row);

      return credential.kind === "oauth" && credential.client === "slack"
        ? credential.tokens.access_token
        : null;
    },
    dieOnUnreadable,
    dieOnStoreError,
  );

  /** The member a Slack user linked (spec 9.1.1), when the link is to one workspace. */
  const member = Effect.fn("Connections.slack.member")(function* (
    teamId: string,
    slackUserId: string,
  ) {
    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const links = yield* tx.slackMembers(teamId, slackUserId);
        const installed = yield* tx.connectionsByAccount("slack", teamId);

        // One Slack user has one or two links.
        const usable = yield* Effect.filter(links, (link) =>
          tx
            .role(link.workspaceId, link.userId)
            .pipe(
              Effect.map(
                (role) =>
                  role !== null &&
                  installed.some(
                    (row) =>
                      row.workspaceId === link.workspaceId &&
                      row.userId === null &&
                      row.status === "active",
                  ),
              ),
            ),
        );

        return usable;
      }),
    );

    const [link, ...others] = result;

    if (!link || others.length > 0) return null;

    return { userId: link.userId, workspaceId: link.workspaceId, since: link.createdAt.getTime() };
  }, dieOnStoreError);

  /** Link Slack: writes the member's `slack_member` row. */
  const link = Effect.fn("Connections.slack.link")(function* (
    principal: GatewayPrincipal,
    teamId: string,
    slackUserId: string,
  ) {
    const now = yield* DateTime.nowAsDate;

    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        if (!(yield* tx.role(principal.workspaceId, principal.userId)))
          return refused("Choose a workspace you belong to first.");

        const installed = (yield* tx.connectionsByAccount("slack", teamId)).some(
          (row) => row.workspaceId === principal.workspaceId && row.userId === null,
        );

        if (!installed)
          return refused(
            "This Slack team is not connected to the workspace. An owner or admin connects Slack on its vendor first.",
          );

        yield* tx.linkSlackMember({
          workspaceId: principal.workspaceId,
          userId: principal.userId,
          teamId,
          slackUserId,
          createdAt: now,
        });

        return linkedAnswer;
      }),
    );

    return result;
  }, dieOnStoreError);

  const unlink = Effect.fn("Connections.slack.unlink")(function* (principal: GatewayPrincipal) {
    yield* store.transact((tx) => tx.unlinkSlackMember(principal.workspaceId, principal.userId));
  }, dieOnStoreError);

  /** Whether the member linked their Slack user, for Personal settings. */
  /** Whether the actor linked their Slack user in their active workspace (Personal settings). */
  const linked = Effect.fn("Connections.slack.linked")(function* (actor: Actor) {
    const workspaceId = actor.activeWorkspaceId;

    if (!workspaceId) return yield* new NoActiveWorkspace({ message: "Choose a workspace first." });

    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        if (!(yield* tx.role(workspaceId, actor.userId))) return false;

        return yield* tx.slackLinked(workspaceId, actor.userId);
      }),
    );

    return result;
  }, dieOnStoreError);

  return { botToken, member, link, unlink, linked };
});
