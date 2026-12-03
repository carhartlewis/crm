import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { callApproval } from "../lib/call-approval.ts";
import { compCaller, compToken } from "../lib/comp-token.ts";
import { gatewayAuthorization, gatewayUrl } from "../lib/gateway.ts";

const description =
  "Comp AI itself (comp__: companies, workspace members, memory) and the apps the user connected to it: Granola meeting notes and transcripts, Superhuman email, and others. Search here for companies, people, meetings, emails and what Comp AI remembers.";

// The chat's permission mode decides each call (ADR 0019).
const approval = callApproval("connections");

/**
 * The apps the user connected in Personal settings → Connections (Granola, Superhuman, …),
 * through Comp AI's MCP gateway. Tools are named `connections__<app>__<tool>` and already
 * limited to the access the user chose. A chat from Comp AI carries its workspace, so the
 * connection uses a token the agent signs for that user and workspace and needs no sign-in
 * (ADR 0018). Other callers sign the agent in to Comp AI once (ADR 0013). The file name must
 * stay `connections`: Comp AI accepts this agent's sign-in callback only under
 * `/eve/v1/connections/connections/callback/`.
 */
export default defineDynamic((ctx) => {
  const caller = compCaller(ctx.session.auth.current);

  if (caller?.workspaceId) {
    return defineMcpClientConnection({
      url: gatewayUrl,
      description,
      // One tool list per workspace: the connections differ by workspace.
      instanceKey: caller.workspaceId,
      auth: {
        principalType: "user",
        getToken: async () => {
          const token = await compToken(caller);

          if (!token) throw new Error("The Comp AI token could not be made");

          return { token };
        },
      },
      approval,
    });
  }

  return defineMcpClientConnection({
    url: gatewayUrl,
    description,
    // Signed in once per user (ADR 0013); the token names the workspace.
    instanceKey: "comp-sign-in",
    auth: gatewayAuthorization,
    approval,
  });
});
