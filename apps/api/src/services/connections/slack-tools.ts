import type { LocalTool } from "@comp/integrations/gateway";
import type { FetchFn } from "@comp/integrations/oauth-client";
import { Option, Schema } from "effect";

/**
 * The `slack` native tools (spec 9.1.1): a workspace Slack connection posts with its bot token.
 * Workflow steps post through these with a write grant; reading channels is read-only.
 */

const PostAnswer = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
  ts: Schema.optional(Schema.String),
});

export type SlackPostAnswer = typeof PostAnswer.Type;

const ChannelsAnswer = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  channels: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.optional(Schema.String),
        is_private: Schema.optional(Schema.Boolean),
        is_member: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  response_metadata: Schema.optional(
    Schema.Struct({ next_cursor: Schema.optional(Schema.String) }),
  ),
});

export type SlackChannelsAnswer = typeof ChannelsAnswer.Type;

/** Slack's Web API with one bot token: the calls the tools make, decoded. */
export interface SlackApi {
  readonly postToChannel: (input: {
    readonly channel: string;
    readonly text: string;
    readonly threadTs?: string | undefined;
  }) => Promise<SlackPostAnswer | null>;
  readonly listChannels: (cursor: string | undefined) => Promise<SlackChannelsAnswer | null>;
}

/** Slack refused the token: the connection needs a reconnect. */
export class SlackSignedOut extends Error {
  override readonly name = "ReconnectRequired";
}

const SIGNED_OUT = new Set(["invalid_auth", "token_revoked", "account_inactive", "not_authed"]);

/** Throws when Slack no longer accepts the token. */
function signedOut(answer: { readonly ok: boolean; readonly error?: string | undefined }) {
  if (!answer.ok && SIGNED_OUT.has(answer.error ?? ""))
    throw new SlackSignedOut("Slack signed out");
}

const decodePost = Schema.decodeUnknownOption(PostAnswer);
const decodeChannels = Schema.decodeUnknownOption(ChannelsAnswer);

export function createSlackApi(token: string, fetchFn: FetchFn = fetch): SlackApi {
  /** One Web API call with form fields, which every method takes, read methods included. */
  const send = async (method: string, fields: URLSearchParams) => {
    const response = await fetchFn(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: fields,
      signal: AbortSignal.timeout(15_000),
    });

    return response.json().catch(() => null);
  };

  return {
    postToChannel: async (input) => {
      const fields = new URLSearchParams({ channel: input.channel, text: input.text });

      if (input.threadTs) fields.set("thread_ts", input.threadTs);

      const answer = Option.getOrNull(decodePost(await send("chat.postMessage", fields)));

      if (answer) signedOut(answer);

      return answer;
    },
    listChannels: async (cursor) => {
      const fields = new URLSearchParams({
        limit: "200",
        exclude_archived: "true",
        types: "public_channel,private_channel",
      });

      if (cursor) fields.set("cursor", cursor);

      const answer = Option.getOrNull(decodeChannels(await send("conversations.list", fields)));

      if (answer) signedOut(answer);

      return answer;
    },
  };
}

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

export function slackTools(api: SlackApi): readonly LocalTool[] {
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
      call: async (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(PostInput)(args));

        if (!input) return failed("channel and text are required.");

        const answer = await api.postToChannel({
          channel: input.channel.replace(/^#/, ""),
          text: input.text,
          threadTs: input.thread_ts,
        });

        if (!answer?.ok) {
          return failed(
            answer?.error === "not_in_channel" || answer?.error === "channel_not_found"
              ? `Add the Comp AI app to ${input.channel} in Slack first.`
              : `Slack did not post the message (${answer?.error ?? "no answer"}).`,
          );
        }

        return text({ channel: answer.channel ?? input.channel, ts: answer.ts ?? null });
      },
    },
    {
      tool: {
        name: "list_channels",
        description:
          "Lists the Slack channels the Comp AI app can see, with whether it is in each. Pass `cursor` from the last answer for the next page.",
        inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      call: async (args) => {
        const input = Option.getOrNull(Schema.decodeUnknownOption(ChannelsInput)(args));

        if (!input) return failed("cursor must be text.");

        const answer = await api.listChannels(input.cursor);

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
      },
    },
  ];
}
