import { gatewayJev } from "@comp/memory/jev-gateway";
import type { LocalTool } from "@comp/integrations/gateway";
import { Context, Effect, Layer, Option } from "effect";
import { AppConfig } from "../../config.ts";
import { Brand } from "../../platform/brand.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { makeRunner } from "../../platform/runtime.ts";
import { Auth } from "../auth/auth.ts";
import { BrowserSignins } from "../browser-signins/browser-signins.ts";
import { makeSchedule } from "../browser-evidence/tools-schedule.ts";
import { pgSignins } from "../browser-evidence/tools-pg.ts";
import { Compliance } from "../compliance/compliance.ts";
import { ComplianceReads } from "../compliance/compliance-reads.ts";
import { Controls } from "../controls/controls.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import { Evidence } from "../evidence/evidence.ts";
import { Memory } from "../memory/memory.ts";
import { People } from "../people/people.ts";
import { Pentests } from "../pentests/pentests.ts";
import { Policies } from "../policies/policies.ts";
import { Risks } from "../risks/risks.ts";
import { Scans } from "../scans/scans.ts";
import { Structure } from "../structure/structure.ts";
import { Tasks } from "../tasks/tasks.ts";
import { VendorFindings } from "../vendors/vendor-findings.ts";
import { Vendors } from "../vendors/vendors.ts";
import { WorkflowDrafts } from "../workflows/workflow-drafts.ts";
import { type AgentContext, agentContext } from "./agent-context.ts";
import { type AgentTool, toLocalTools } from "./agent-tool.ts";
import { CompDirectory } from "./comp-directory.ts";
import { type CompToolDeps, compTools } from "./comp-tool-list.ts";
import { jevSubject } from "./jev-subject-adapter.ts";
import { scheduleSignin } from "./signins-adapter.ts";
import { startWorkflowWith } from "./start-workflow-tool.ts";
import { toolWeb } from "./web-adapter.ts";

/**
 * Comp AI's own tools on the MCP gateway (ADR 0018), as a service: the gateway calls them as
 * Promise tools through this layer's runner; Effect code takes them as Effects (`toolsFor`).
 */

export interface CompToolsService {
  /** The tools as the MCP gateway calls them: each call runs in this layer's context. */
  readonly forCaller: (caller: EnrichmentToolCaller) => readonly LocalTool[];
  /** The same tools as Effects, for Effect code (workflow steps and the workflow editor). */
  readonly toolsFor: (caller: EnrichmentToolCaller) => readonly AgentTool[];
  /** Who the agent works for (`GET /api/agent/context`); null when the caller isn't a member. */
  readonly contextFor: (caller: {
    readonly userId: string;
    readonly workspaceId: string;
  }) => Effect.Effect<AgentContext | null>;
}

/** The CRM tools for a gateway caller; tests provide `CompTools.of(...)` with fakes. */
export class CompTools extends Context.Service<CompTools, CompToolsService>()(
  "@comp/api/comp-tools/CompTools",
) {
  static readonly layer = Layer.effect(
    CompTools,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const directory = yield* CompDirectory;
      const signins = yield* BrowserSignins;
      const drafts = yield* WorkflowDrafts;
      const web = yield* Brand;
      const runner = yield* makeRunner();

      const deps: CompToolDeps = {
        calendar: { db: pool, tokens: (yield* Auth).googleTokens },
        directory,
        memory: (yield* Memory).agent,
        subject: jevSubject(Option.isSome(config.aiGatewayApiKey) ? gatewayJev() : null),
        web: web ? toolWeb(web) : null,
        // Without the agent secret the workflow agent can't open the editor chat.
        startWorkflow: Option.isSome(config.agentProxySecret)
          ? startWorkflowWith(directory, drafts.start)
          : undefined,
        browserEvidence: {
          signins: (workspaceId) => pgSignins(pool, workspaceId),
          schedule: makeSchedule(pool, drafts, scheduleSignin(signins)),
        },
        compliance: {
          reads: yield* ComplianceReads,
          compliance: yield* Compliance,
          controls: yield* Controls,
          evidence: yield* Evidence,
          tasks: yield* Tasks,
          people: yield* People,
          policies: yield* Policies,
          vendors: yield* Vendors,
          risks: yield* Risks,
          structure: yield* Structure,
        },
        vendorFindings: { findings: yield* VendorFindings, scans: yield* Scans },
        pentests: yield* Pentests,
      };

      const toolsFor = (caller: EnrichmentToolCaller) => compTools(deps, caller);

      const contextFor = Effect.fn("CompTools.contextFor")(function* (caller: {
        readonly userId: string;
        readonly workspaceId: string;
      }) {
        return yield* agentContext(directory, caller);
      }, dieOnStoreError);

      return CompTools.of({
        forCaller: (caller) => toLocalTools(runner, toolsFor(caller)),
        toolsFor,
        contextFor,
      });
    }),
  );
}
