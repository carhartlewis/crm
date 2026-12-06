import type { UsageOrigin } from "@comp/core/usage";
import type { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AgentTool } from "../comp-tools/agent-tool.ts";
import type { ToolWeb } from "../comp-tools/web-adapter.ts";
import type { AgentCaller } from "../memory/memory.ts";
import type { EnrichmentCaller, EnrichmentService } from "./enrichment.ts";
import { companyEnrichmentTools } from "./enrichment-tools-companies.ts";
import { peopleEnrichmentTools } from "./enrichment-tools-people.ts";
import { relayFor } from "./enrichment-tools-shared.ts";

/**
 * People and company enrichment tools on the gateway (ADR 0027). Each relays one treg contract
 * through the Enrichment service, which files what it cost under the workspace, and answers with
 * the result in one shape plus its `usage` (the chat shows the price next to the step). They
 * read only, so they run in every permission mode; the agent decides what a result means.
 */

/** The gateway caller, with what runs the turn and its record when an agent token said so. */
export type EnrichmentToolCaller = AgentCaller & {
  readonly origin?: UsageOrigin;
  readonly record?: { readonly kind: string; readonly id: string } | null;
};

export interface CompMatch {
  readonly contactId: string;
  readonly email: string | null;
  readonly linkedinUrl: string | null;
}

export interface EnrichmentToolDeps {
  readonly enrichment: EnrichmentService;
  /** context.dev, the photo fallback when a profile has none. */
  readonly web: ToolWeb | null;
  /** The workspace's contacts that already have one of these emails or LinkedIn URLs. */
  readonly matches: (
    workspaceId: string,
    emails: readonly string[],
    linkedinUrls: readonly string[],
  ) => Effect.Effect<readonly CompMatch[], StoreError>;
}

export function enrichmentTools(
  deps: EnrichmentToolDeps,
  gatewayCaller: EnrichmentToolCaller,
): readonly AgentTool[] {
  const caller: EnrichmentCaller = {
    userId: gatewayCaller.userId,
    workspaceId: gatewayCaller.workspaceId,
    origin: gatewayCaller.origin ?? "chat",
    record: gatewayCaller.record ?? null,
  };

  const relay = relayFor(deps.enrichment, caller);

  return [...peopleEnrichmentTools(deps, caller, relay), ...companyEnrichmentTools(relay)];
}
