import { Schema } from "effect";
import { apiUrl } from "./gateway.ts";

export async function lookup(team: string | undefined, user?: string): Promise<Response | null> {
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

const decodeToken = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));

export async function slackBotToken(teamId: string | undefined) {
  const response = await lookup(teamId);

  if (!response) throw new Error("Slack installation was disconnected");

  return decodeToken(await response.json()).token;
}
