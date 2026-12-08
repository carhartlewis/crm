import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import type { AgentTool } from "../comp-tools/agent-tool.ts";
import type { ControlsService } from "../controls/controls.ts";
import type { EvidenceService } from "../evidence/evidence.ts";
import type { PeopleService } from "../people/people.ts";
import type { PoliciesService } from "../policies/policies.ts";
import type { RisksService } from "../risks/risks.ts";
import type { StructureService } from "../structure/structure.ts";
import type { TasksService } from "../tasks/tasks.ts";
import type { VendorsService } from "../vendors/vendors.ts";
import type { ComplianceService } from "./compliance.ts";
import { complianceReadTools } from "./compliance-tools-reads.ts";
import { complianceRecordTools } from "./compliance-tools-records.ts";
import type { ToolContext } from "./compliance-tools-schemas.ts";
import { complianceWorkTools } from "./compliance-tools-work.ts";
import type { ComplianceReadsService } from "./compliance-reads.ts";

/**
 * The compliance tools on the gateway (spec 11): `comp__<tool>`, registered in `compTools`. Each
 * runs as the caller through the same services as the HttpApi, so the permissions of spec 12
 * hold. Reads carry `readOnlyHint`; writes that can make a control fail, change what people must
 * acknowledge or stop a finding from blocking are destructive, so Auto asks first, as are the
 * structure removals (ADR 0067). A workflow's steps never get `publish_policy`, `accept_risk` or a
 * structure edit.
 */

export interface ComplianceToolDeps {
  readonly reads: ComplianceReadsService;
  readonly compliance: ComplianceService;
  readonly controls: ControlsService;
  readonly evidence: EvidenceService;
  readonly tasks: TasksService;
  readonly people: PeopleService;
  readonly policies: PoliciesService;
  readonly vendors: VendorsService;
  readonly risks: RisksService;
  readonly structure: StructureService;
}

export function complianceTools(
  deps: ComplianceToolDeps,
  caller: EnrichmentToolCaller,
): readonly AgentTool[] {
  const context: ToolContext = {
    actor: { userId: caller.userId, activeWorkspaceId: caller.workspaceId },
    origin: caller.origin === "workflow" ? "workflow" : "agent",
    fromWorkflow: caller.origin === "workflow",
  };

  return [
    ...complianceReadTools(deps, context),
    ...complianceWorkTools(deps, context),
    ...complianceRecordTools(deps, context),
  ];
}
