import { Effect, Option, Schema } from "effect";
import type { AgentTool, ToolArguments } from "../../domains/comp-tools/agent-tool.ts";
import type { SlackApi } from "./client.ts";

/**
 * The `slack` native tools (spec 9.1.1): a workspace Slack connection posts with its bot token.
 * Workflow steps post through these with a write grant; reading channels is read-only.
 */

const PostInput = Schema.Struct({
  channel: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40_000)),
  thread_ts: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
});

const ChannelsInput = Schema.Struct({
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});

const text = <A>(value: A) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const failed = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message }],
});

/** One Slack call; a rejection is a defect that carries the client's own error. */
const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error }).pipe(
    Effect.catch((error) => Effect.die(error)),
  );

export function slackTools(api: SlackApi): readonly AgentTool[] {
  return [
    {
      tool: {
        name: "post_message",
        description:
          "Posts a message to a Slack channel as the Comp AI app. `channel` is a channel id or #name the app is in; `thread_ts` replies in a thread.",
        inputSchema: {
          type: "object",
          properties: {
            channel: { type: "string" },
            text: { type: "string" },
            thread_ts: { type: "string" },
          },
          required: ["channel", "text"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      call: Effect.fnUntraced(function* (args: ToolArguments) {
        const input = Option.getOrNull(Schema.decodeUnknownOption(PostInput)(args));

        if (!input) return failed("channel and text are required.");

        const answer = yield* call(() =>
          api.postToChannel({
            channel: input.channel.replace(/^#/, ""),
            text: input.text,
            threadTs: input.thread_ts,
          }),
        );

        if (!answer?.ok) {
          return failed(
            answer?.error === "not_in_channel" || answer?.error === "channel_not_found"
              ? `Add the Comp AI app to ${input.channel} in Slack first.`
              : `Slack did not post the message (${answer?.error ?? "no answer"}).`,
          );
        }

        return text({ channel: answer.channel ?? input.channel, ts: answer.ts ?? null });
      }),
    },
    {
      tool: {
        name: "list_channels",
        description:
          "Lists the Slack channels the Comp AI app can see, with whether it is in each. Pass `cursor` from the last answer for the next page.",
        inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      call: Effect.fnUntraced(function* (args: ToolArguments) {
        const input = Option.getOrNull(Schema.decodeUnknownOption(ChannelsInput)(args));

        if (!input) return failed("cursor must be text.");

        const answer = yield* call(() => api.listChannels(input.cursor));

        if (!answer?.ok)
          return failed(`Slack did not list channels (${answer?.error ?? "no answer"}).`);

        return text({
          channels: (answer.channels ?? []).map((channel) => ({
            id: channel.id,
            name: channel.name ?? null,
            private: channel.is_private === true,
            app_is_member: channel.is_member === true,
          })),
          next_cursor: answer.response_metadata?.next_cursor || null,
        });
      }),
    },
  ];
}
