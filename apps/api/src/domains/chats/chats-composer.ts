/**
 * The chats service's composer side: prewarmed sessions, the composer's prompts, and messages
 * sent while the agent works.
 */
import { composerPrompts, type ComposerContext } from "@comp/core/chat";
import { Effect, Option } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { ChatsDeps } from "./chats-access.ts";
import {
  agentDown,
  callerIn,
  type ChatActor,
  PREWARM_CHECK_MS,
  PREWARM_TTL_SECONDS,
  prewarmKey,
  RECOMMEND_WAIT_MS,
} from "./chats-rules.ts";
import { FOLLOW_UP_WAIT_MS, type FollowUpMode, jevFollowUpJudge } from "./follow-up.ts";

export function chatsComposer({ agent, jev, kv, member, visibleChat }: ChatsDeps) {
  const judge = jev ? jevFollowUpJudge(jev) : null;

  /** The prewarmed session when it still lives, or a new one. */
  const createSession = Effect.fnUntraced(function* (actor: ChatActor, workspaceId: string) {
    if (!agent) return yield* agentDown();

    const caller = callerIn(actor, actor.activeWorkspaceId);
    const prewarmed = yield* kv.take(prewarmKey(workspaceId, actor.id));

    // A session made before the agent restarted (a deploy, a dev reload) is gone, and the first
    // message would fail with "The session is no longer active". A quick read proves it lives.
    if (prewarmed !== null) {
      const alive = yield* agent.readEvents(caller, prewarmed, 0).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
        Effect.timeoutOption(PREWARM_CHECK_MS),
        Effect.map(Option.getOrElse(() => false)),
      );

      if (alive) return prewarmed;
    }

    return yield* agent.createSession(caller).pipe(Effect.mapError(agentDown));
  });

  const prewarm = Effect.fn("Chats.prewarm")(function* (actor: ChatActor) {
    const workspaceId = yield* member(actor);

    if (!agent) return yield* agentDown();

    const key = prewarmKey(workspaceId, actor.id);

    if ((yield* kv.get(key)) !== null) return;

    const sessionId = yield* agent
      .createSession(callerIn(actor, actor.activeWorkspaceId))
      .pipe(Effect.mapError(agentDown));

    yield* kv.set(key, sessionId, PREWARM_TTL_SECONDS);
  }, dieOnStoreError);

  const recommend = Effect.fn("Chats.recommend")(function* (
    actor: ChatActor,
    chatId: string | null,
    draft: string,
    context?: ComposerContext | undefined,
  ) {
    yield* member(actor);

    const stored = chatId === null ? undefined : yield* visibleChat(actor, chatId);

    const subject =
      stored?.recordId &&
      stored.recordKind &&
      (context?.id !== stored.recordId || context.kind !== stored.recordKind)
        ? { kind: stored.recordKind, id: stored.recordId, name: "" }
        : context;

    const prompts = composerPrompts(subject);

    if (draft && jev) {
      const choices = new Map(prompts.map((prompt, index) => [`prompt_${index}`, prompt]));

      const result = yield* jev
        .decide({
          state: {
            draft,
            chat: stored?.title,
            location: subject ?? { kind: chatId ? "chat" : "overview" },
          },
          questions: {
            intent: {
              type: "choice",
              instructions:
                "Choose a prompt only if the draft clearly expresses its intent in this context. Choose none for small talk, ambiguous fragments, or a different request.",
              criteria: Object.fromEntries([...choices, ["none", "No relevant prompt"]]),
            },
          },
        })
        .pipe(Effect.option, Effect.timeoutOption(RECOMMEND_WAIT_MS));

      const answer = Option.getOrNull(Option.flatten(result))?.answers["intent"];
      const selected = answer?.type === "choice" ? choices.get(answer.choice) : undefined;

      if (selected && answer?.type === "choice" && answer.probability >= 0.8) return [selected];
    }

    return draft
      ? prompts.filter((prompt) => prompt.toLowerCase().startsWith(draft.toLowerCase()))
      : prompts;
  }, dieOnStoreError);

  const followUp = Effect.fn("Chats.followUp")(function* (
    actor: ChatActor,
    id: string,
    input: { message: string; task: string },
  ) {
    yield* visibleChat(actor, id);

    if (!judge) return { mode: "steer" as const };

    // A slow answer would hold the message back: past the wait, it steers.
    const mode = yield* judge({
      task: input.task.slice(0, 4000),
      message: input.message.slice(0, 4000),
    }).pipe(
      Effect.timeoutOption(FOLLOW_UP_WAIT_MS),
      Effect.map(Option.getOrElse((): FollowUpMode => "steer")),
    );

    return { mode };
  }, dieOnStoreError);

  return { createSession, prewarm, recommend, followUp };
}
