import { FINDING_STATUSES, SEVERITIES } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Schema } from "effect";
import { type AgentTool, run, tool } from "../comp-tools/agent-tool.ts";
import { ToolRefused } from "../comp-tools/errors.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import type { ScansService } from "../scans/scans.ts";
import type { VendorFindingsService } from "../vendors/vendor-findings.ts";

/**
 * The phase 2 compliance tools on the gateway (spec 11): vendor findings and scans. They join
 * `compTools` beside `complianceTools`. The list reads; Scan now writes a scan row but changes no
 * vendor account; a status change can stop a finding from blocking evidence, so it is
 * destructive and Auto asks first. A workflow's steps never send an acceptance.
 */

export interface VendorToolDeps {
  readonly findings: Pick<VendorFindingsService, "list" | "setStatus">;
  readonly scans: Pick<ScansService, "scanNow">;
}

const Level = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

export function vendorFindingTools(
  deps: VendorToolDeps,
  caller: EnrichmentToolCaller,
): readonly AgentTool[] {
  const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };
  const fromWorkflow = caller.origin === "workflow";

  return [
    tool(
      {
        name: "list_vendor_findings",
        description:
          "Findings of vendor scans (such as AWS), newest first: check, resource, severity, status, and whether a full scan verified the fix. Filter by vendor, severity, status or a linked SCF control such as VPM-06.",
        readOnly: true,
        input: Schema.Struct({
          vendor_id: Schema.optional(Schema.String).annotate({
            description: "A vendor id, such as vnd_…",
          }),
          severity: Schema.optional(Schema.Literals(SEVERITIES)),
          status: Schema.optional(Schema.Literals(FINDING_STATUSES)),
          control: Schema.optional(Schema.String).annotate({
            description: "An SCF control id, such as IAC-02: findings linked to it.",
          }),
        }),
      },
      (input) => run(deps.findings.list(actor, input)),
    ),
    tool(
      {
        name: "scan_vendor",
        description:
          "Start a read-only scan of a vendor's connection, such as an AWS account. It changes nothing in the vendor account. When a scan already runs, it returns that scan.",
        readOnly: false,
        destructive: false,
        input: Schema.Struct({
          connection_id: Schema.String.annotate({
            description: "A workspace connection id with a scan, such as cnx_…",
          }),
        }),
      },
      (input) => run(deps.scans.scanNow(actor, input.connection_id)),
    ),
    tool(
      {
        name: "set_vendor_finding_status",
        description:
          "Set a vendor finding's status: open, in_progress, resolved, false_positive or wont_fix. A person's close is not proof: only a full scan verifies a fix. wont_fix on a high or critical finding needs an acceptance with an expiry at most 365 days away, which only owners and admins can give; it stops the finding from blocking until then.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({
          finding_id: Schema.String.annotate({ description: "A finding id, such as vfd_…" }),
          status: Schema.Literals(FINDING_STATUSES),
          acceptance: Schema.optional(
            Schema.Struct({
              expires_at: Schema.String.annotate({
                description: "An ISO date at most 365 days away.",
              }),
              residual_likelihood: Level,
              residual_impact: Level,
              note: Schema.optional(Schema.NullOr(Schema.String)).annotate({
                description: "Why the finding is accepted.",
              }),
            }),
          ),
        }),
      },
      (input) => {
        // A workflow's steps never accept a risk (spec 11), as `comp__accept_risk`.
        if (fromWorkflow && input.acceptance) {
          return run(
            Effect.fail(
              new ToolRefused({ message: "A workflow step cannot accept a finding's risk." }),
            ),
          );
        }

        const acceptance = input.acceptance
          ? { ...input.acceptance, id: createId(ID_PREFIXES.risk_acceptance) }
          : undefined;

        return run(
          deps.findings
            .setStatus(actor, input.finding_id, { status: input.status, acceptance })
            .pipe(
              Effect.as(
                acceptance
                  ? { status: input.status, acceptance_id: acceptance.id }
                  : { status: input.status },
              ),
            ),
        );
      },
    ),
  ];
}
