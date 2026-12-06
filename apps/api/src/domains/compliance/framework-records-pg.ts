import { workspacePolicyText } from "@comp/compliance/policy-facts";
import { observedTools } from "../hub/listeners/policy-drift-pg.ts";
import { fillTemplate, POLICY_TEMPLATES } from "@comp/compliance/policy-templates";
import { ID_PREFIXES } from "@comp/core/ids";
import { ensureRiskForSource } from "../hub/writers/risks-pg.ts";
import type { AdoptedControl, EvidenceRow } from "./adoption.ts";
import type { ComplianceDeps, WriteCtx } from "./context-pg.ts";

export async function provisionFrameworkRecords(
  { tx, caller, now, event, run }: WriteCtx,
  deps: Pick<ComplianceDeps, "newId">,
  releaseId: string,
  items: readonly EvidenceRow[],
  controls: readonly AdoptedControl[],
) {
  if (!controls.length) return;
  const { workspaceId, userId } = caller;
  const workspace = await tx.orm.public.Workspace.where({ id: workspaceId }).first();

  if (!workspace) throw new Error("Workspace missing during framework adoption");

  const companyName = workspace.name;
  const tools = await run(observedTools(tx, workspaceId));

  // The caller holds the adoption lock for this workspace throughout provisioning.
  async function provisionPolicy(template: (typeof POLICY_TEMPLATES)[number]) {
    const links = new Map<string, string>();

    for (const code of template.evidence) {
      for (const id of items.find((item) => item.code === code)?.controlIds ?? []) {
        if (!links.has(id)) links.set(id, code);
      }
    }

    if (!links.size) return;

    const known = await tx.orm.public.Policy.where({
      workspaceId,
      templateKey: template.key,
    }).first();

    const policyId = known?.id ?? deps.newId(ID_PREFIXES.policy);

    if (!known) {
      // An existing policy authored by the workspace already covers this template.
      if (await tx.orm.public.Policy.where({ workspaceId, name: template.name }).first()) return;
      await tx.orm.public.Policy.create({
        id: policyId,
        workspaceId,
        templateKey: template.key,
        name: template.name,
        description: template.description,
        ownerUserId: userId,
        facts: {},
      });
      await tx.orm.public.PolicyVersion.create({
        id: deps.newId(ID_PREFIXES.policy_version),
        workspaceId,
        policyId,
        revision: 1,
        ...workspacePolicyText(
          fillTemplate(template.body, { company: companyName }),
          (fact) => tools[fact],
        ),
        createdById: userId,
      });
      await event({ type: "policy.created", subjectId: policyId, payload: {} });
    }

    const pairs = JSON.stringify(
      Array.from(links, ([control_id, evidence_code]) => ({ control_id, evidence_code })),
    );

    await tx.execute(
      tx.raw.sql`INSERT INTO policy_control (workspace_id,policy_id,control_id,evidence_code)
      SELECT ${workspaceId}, ${policyId}, control_id, evidence_code
      FROM jsonb_to_recordset(${pairs}::jsonb) AS p(control_id text,evidence_code text)
      ON CONFLICT (policy_id, control_id) DO NOTHING`
        .affectedCount()
        .build(),
    );
  }

  for (const template of POLICY_TEMPLATES) {
    // oxlint-disable-next-line no-await-in-loop -- share one transaction and record events in catalog order.
    await provisionPolicy(template);
  }

  const controlIds = new Map(controls.map((c) => [c.scfId, c.id]));

  const mappings = await tx.orm.public.ScfControlRisk.where({ releaseId, likelihood: "likely" })
    .where((row) => row.controlId.in([...controlIds.keys()]))
    .all();

  const byRisk = new Map<string, string[]>();

  for (const mapping of mappings) {
    const id = controlIds.get(mapping.controlId);

    if (!id) continue;
    const linked = byRisk.get(mapping.riskId) ?? [];
    linked.push(id);
    byRisk.set(mapping.riskId, linked);
  }

  if (!byRisk.size) return;

  const risks = await tx.orm.public.ScfRisk.where({ releaseId })
    .where((row) => row.id.in([...byRisk.keys()]))
    .all();

  for (const risk of risks) {
    // oxlint-disable-next-line no-await-in-loop -- each writer uses the adoption transaction.
    await run(
      ensureRiskForSource(
        tx,
        { workspaceId, now, emit: event },
        {
          sourceKind: "framework",
          sourceId: risk.id,
          title: risk.name,
          description: risk.description,
          category: risk.grouping,
          scfRiskId: risk.id,
          ownerUserId: null,
          controlIds: byRisk.get(risk.id) ?? [],
        },
      ),
    );
  }
}
