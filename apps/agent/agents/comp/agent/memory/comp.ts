import { defineMemory } from "eve/memory";
import { byPrincipal } from "eve/memory/scope";
import { compMemory } from "../lib/comp-memory.ts";
import { compToken } from "../lib/comp-token.ts";
import { apiUrl } from "../lib/gateway.ts";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { compMemoryProvider } from "../lib/memory-provider.ts";

/**
 * What Comp AI remembers (ADR 0014): the member's own company and every company in Comp AI.
 * Stored in Supermemory behind the Comp AI API, reached with the same token as the connections
 * gateway: for a chat from Comp AI, one the agent signs for the chat's workspace (ADR 0018).
 */
export default defineMemory({
  description:
    "Comp AI memory: lasting facts about the member's own company and the companies in their Comp AI, from website research, members' notes, and what Jev kept from chats and sent emails.",
  provider: compMemoryProvider({
    memoryFor: (caller) => compMemory({ apiUrl, token: () => compToken(caller) }),
    // Jev runs on the Vercel AI Gateway and alone decides what a chat adds; without a key, nothing.
    jev:
      process.env["AI_GATEWAY_API_KEY"] || process.env["VERCEL_OIDC_TOKEN"] ? gatewayJev() : null,
  }),
  scope: byPrincipal,
});
