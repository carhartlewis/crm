import { CurrentSession, CurrentUser } from "@comp/core/api";
import { Effect } from "effect";
import type { ChatActor } from "../domains/chats/chats.ts";
import type { Actor } from "../domains/connections/connections.ts";

/** The acting user and the session's workspace; services verify membership. */
export const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

/** The acting user as the agent sees them, and the session's workspace (ADR 0018). */
export const chatActor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    activeWorkspaceId: session.activeWorkspaceId,
  } satisfies ChatActor;
});

/** Runs a service call as the acting user. */
export const as = <A, E, R>(fn: (who: Effect.Success<typeof actor>) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(actor, fn);
