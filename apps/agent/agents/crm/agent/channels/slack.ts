import { Schema } from "effect";
import { slackChannel } from "eve/channels/slack";
import { apiUrl } from "../lib/gateway.ts";

async function lookup(team: string | undefined, user?: string): Promise<Response | null> {
  const secret = process.env["AGENT_PROXY_SECRET"];

  if (!team || !secret) throw new Error("Missing Slack installation");
  const url = new URL("/api/agent/slack", apiUrl);
  url.searchParams.set("team", team);

  if (user) url.searchParams.set("user", user);
  const res = await fetch(url, { headers: { authorization: "Bearer " + secret } });

  if (res.status === 404) return null;

  if (!res.ok) throw new Error("Slack connection lookup failed");

  return res;
}

const decodeCaller = Schema.decodeUnknownSync(
  Schema.Struct({
    userId: Schema.String,
    workspaceId: Schema.String,
    origin: Schema.String,
    since: Schema.Number,
  }),
);

const decodeToken = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));

async function caller(team: string | undefined, user: string | undefined, thread: string) {
  if (!user) return null;
  const data = await lookup(team, user);

  if (!data) return null;
  const person = decodeCaller(await data.json());

  // After connecting to another CRM account or workspace, start a fresh Slack thread.
  if (!(Number(thread) * 1000 >= person.since)) return null;

  return {
    auth: {
      authenticator: "slack",
      principalType: "user" as const,
      principalId: person.userId,
      attributes: { workspaceId: person.workspaceId, permissionMode: "manual" },
    },
    guidance: `Link each CRM record you identify using its actual tool-returned ID: ${person.origin}/companies?sheet=company:ID, ${person.origin}/contacts?sheet=contact:ID or ${person.origin}/deals?sheet=deal:ID.`,
  };
}

export default slackChannel({
  botName: "CRM",
  credentials: {
    botToken: async ({ teamId }) => {
      const response = await lookup(teamId);

      if (!response) throw new Error("Slack installation was disconnected");

      return decodeToken(await response.json()).token;
    },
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
        "Connect Slack in CRM under Settings → Connections, then send a new direct message.",
      );

    return result;
  },
  async onAnswers(ctx, submission) {
    if (!ctx.slack.channelId.startsWith("D")) return null;

    return caller(ctx.slack.teamId, submission.user.id, ctx.slack.threadTs);
  },
});
