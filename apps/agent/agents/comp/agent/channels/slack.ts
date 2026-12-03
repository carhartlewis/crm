import { Schema } from "effect";
import { slackRecordLinks } from "../lib/slack-links.ts";
import { defineSlackRenderer, slackChannel } from "eve/channels/slack";
import { lookup, slackBotToken } from "../lib/slack-installation.ts";

const decodeCaller = Schema.decodeUnknownSync(
  Schema.Struct({
    userId: Schema.String,
    workspaceId: Schema.String,
    origin: Schema.String,
    since: Schema.Number,
  }),
);

const isText = Schema.is(Schema.String);

async function caller(team: string | undefined, user: string | undefined, thread: string) {
  if (!user) return null;
  const data = await lookup(team, user);

  if (!data) return null;
  const person = decodeCaller(await data.json());

  // After connecting to another Comp AI account or workspace, start a fresh Slack thread.
  if (!(Number(thread) * 1000 >= person.since)) return null;

  return {
    auth: {
      authenticator: "slack",
      principalType: "user" as const,
      principalId: person.userId,
      attributes: {
        workspaceId: person.workspaceId,
        compOrigin: person.origin,
        permissionMode: "manual",
      },
    },
    guidance: `This is a native Slack DM. Load slack-replies with eve__skill before responding. For requests to change Comp AI data, also load slack-actions. Use ${person.origin} as the Comp AI origin for named record links.`,
  };
}

export default slackChannel({
  botName: "Comp AI",
  renderers: [
    defineSlackRenderer({
      events: {
        "content.completed"(event, ctx, next) {
          const { kind, phase, value } = event.data;
          const origin = ctx.session.auth.current?.attributes["compOrigin"];

          if (kind !== "text" || phase !== "reply" || !isText(value) || !isText(origin))
            return next();

          return next({
            ...event,
            data: { ...event.data, value: slackRecordLinks(value, origin) },
          });
        },
      },
    }),
  ],
  credentials: {
    botToken: ({ teamId }) => slackBotToken(teamId),
  },
  uploadPolicy: "disabled",
  onAppMention: () => null,
  onMessage: () => null,
  async onDirectMessage(ctx, message) {
    if (message.author?.isBot !== false || !message.channelId.startsWith("D")) return null;

    const result = await caller(
      message.installationTeamId ?? message.teamId,
      message.author?.userId,
      message.threadTs,
    );

    if (!result)
      await ctx.thread.post(
        "Connect Slack in Comp AI under Settings → Connections, then send a new direct message.",
      );

    return result;
  },
  async onAnswers(ctx, submission) {
    if (!ctx.slack.channelId.startsWith("D")) return null;

    return caller(ctx.slack.teamId, submission.user.id, ctx.slack.threadTs);
  },
});
