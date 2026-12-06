import type { Kv } from "@comp/core/kv";
import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { ConnectionsService } from "../../connections/connections.ts";
import { createSlackApi } from "../../../integrations/slack/client.ts";
import type { SigninNotifierStoreService } from "./signin-notifier-store.ts";

/** The adapter of `SigninNotifierStore`: `slack_member` in Postgres, Slack's API and Redis. */
export function pgSigninNotifierStore(
  pool: Pool,
  slack: Pick<ConnectionsService["slack"], "botToken">,
  kv: Pick<Kv, "increment">,
): SigninNotifierStoreService {
  return {
    slackUsers: (workspaceId, userId) =>
      storeCall("signinNotifier.slackUsers", async () => {
        const { rows } = await pool.query<{ team_id: string; slack_user_id: string }>(
          `SELECT team_id, slack_user_id FROM slack_member WHERE workspace_id = $1 AND user_id = $2`,
          [workspaceId, userId],
        );

        return rows.map((row) => ({ teamId: row.team_id, slackUserId: row.slack_user_id }));
      }),
    botToken: (teamId) => slack.botToken(teamId),
    post: (token, slackUserId, text) =>
      storeCall("signinNotifier.post", async () => {
        await createSlackApi(token).postToChannel({ channel: slackUserId, text });
      }),
    count: (key, windowSeconds) =>
      storeCall("signinNotifier.count", () => kv.increment(key, windowSeconds)),
  };
}
