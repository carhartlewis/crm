import type { FetchFn } from "@comp/integrations/oauth-client";
import { Option, Schema } from "effect";

/** Slack's Web API with a workspace connection's bot token (spec 9.1.1). */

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

/**
 * Slack refused the token: the connection needs a reconnect. Named `ReconnectRequired`, as
 * `@comp/integrations` names a lost grant, so the gateway tells the agent to connect again.
 */
export class SlackSignedOut extends Schema.TaggedError<SlackSignedOut>()("SlackSignedOut", {
  message: Schema.String,
}) {
  override readonly name = "ReconnectRequired";
}

const SIGNED_OUT = new Set(["invalid_auth", "token_revoked", "account_inactive", "not_authed"]);

/** Throws when Slack no longer accepts the token. */
function signedOut(answer: { readonly ok: boolean; readonly error?: string | undefined }) {
  if (!answer.ok && SIGNED_OUT.has(answer.error ?? ""))
    throw new SlackSignedOut({ message: "Slack signed out" });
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
