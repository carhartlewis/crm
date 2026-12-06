import type { Pool } from "pg";
import { calendarTool } from "../../integrations/google-calendar/google-calendar.ts";
import type { AuthService } from "../auth/auth.ts";
import { type BrowserEvidenceToolDeps, browserEvidenceTools } from "../browser-evidence/tools.ts";
import { type ComplianceToolDeps, complianceTools } from "../compliance/compliance-tools.ts";
import { type VendorToolDeps, vendorFindingTools } from "../compliance/compliance-tools-vendor.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import type { Pentests } from "../pentests/pentests.ts";
import { pentestTools } from "../pentests/tools.ts";
import type { AgentTool } from "./agent-tool.ts";
import type { CompDirectoryService } from "./comp-directory.ts";
import { type FactSubject, memoryTools, type ToolMemory } from "./memory-tools.ts";
import { type StartWorkflow, startWorkflowTools } from "./start-workflow-tool.ts";
import type { ToolWeb } from "./web-adapter.ts";
import { webTools } from "./web-tools.ts";

/**
 * Comp AI's own tools on the MCP gateway (ADR 0018): the agent reaches members, memory and the
 * compliance records the same way as connected apps, as `comp__<tool>`. Each runs as the caller
 * in the workspace their token names. Reads carry `readOnlyHint`; the agent asks before any
 * other. The CRM's tools (companies, contacts, deals, activity, mail, people search, intel and
 * fields) are no longer listed (spec 4.10).
 */

export interface CompToolDeps {
  /** The member's Google Calendar: their mailbox rows and Google tokens. */
  readonly calendar?: {
    readonly db: Pick<Pool, "query">;
    readonly tokens: AuthService["googleTokens"];
  };
  readonly directory: CompDirectoryService;
  readonly memory: ToolMemory;
  /** Which company a fact the agent gives no company for is about (Jev, when configured). */
  readonly subject: FactSubject;
  /** context.dev, when the API has a key; without it the web tools aren't listed. */
  readonly web: ToolWeb | null;
  /** The compliance records and the hub (spec 11); without it those tools aren't listed. */
  readonly compliance?: ComplianceToolDeps;
  /** Vendor findings and scans (spec 9.1.6, 11); without it those tools aren't listed. */
  readonly vendorFindings?: VendorToolDeps;
  /** Pentest runs and findings (spec 9.2, 11); without it those tools aren't listed. */
  readonly pentests?: Pentests["Service"];
  /** Scheduled browser captures and saved sign-ins (ADR 0058); without it those tools aren't listed. */
  readonly browserEvidence?: BrowserEvidenceToolDeps;
  /** Starts a workflow draft (spec 6); without it `comp__start_workflow` isn't listed. */
  readonly startWorkflow?: StartWorkflow;
}

/** The caller's tools. `caller` comes from a verified token (OAuth MCP or agent token). */
export function compTools(deps: CompToolDeps, caller: EnrichmentToolCaller): readonly AgentTool[] {
  return [
    ...(deps.web ? webTools(deps.web) : []),
    ...memoryTools(deps, caller),
    ...(deps.calendar ? [calendarTool(deps.calendar.db, caller, deps.calendar.tokens)] : []),
    ...(deps.compliance ? complianceTools(deps.compliance, caller) : []),
    ...(deps.vendorFindings ? vendorFindingTools(deps.vendorFindings, caller) : []),
    ...(deps.pentests ? pentestTools(deps.pentests, caller) : []),
    // A workflow's own steps and agent sessions never start or schedule other workflows.
    ...(deps.startWorkflow && caller.origin !== "workflow"
      ? startWorkflowTools(deps.startWorkflow, caller)
      : []),
    ...(deps.browserEvidence && caller.origin !== "workflow"
      ? browserEvidenceTools(deps.browserEvidence, caller)
      : []),
  ];
}
