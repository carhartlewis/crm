import type { Evidence, EvidenceControl, Policy, PolicyControl } from "./rows.ts";

/**
 * Policy templates for New policy: the policies the SCF evidence request list asks for
 * (`E-GOV-01.1` Security, Compliance & Resilience Governance Policy, `E-GOV-01.10` Continuous
 * Monitoring Policy, …), as far as the workspace's frameworks ask for them. Picking one names
 * the policy and links the controls that item proves, with the item as each link's evidence
 * code, so the published policy proves it. Pure, so tested.
 */

/** The ERL items that are policies. */
const POLICY_ITEM_PREFIX = "E-GOV-01.";

export interface PolicyTemplate {
  /** The ERL item, such as `E-GOV-01.10`. */
  readonly code: string;
  readonly name: string;
  /** The workspace controls the item proves, by id. */
  readonly controlIds: readonly string[];
}

/** An item's number after the prefix, so `.2` sorts before `.10`. */
const itemNumber = (code: string) => Number(code.slice(POLICY_ITEM_PREFIX.length)) || 0;

/**
 * The templates a new policy can start from, in catalog order: every policy item the
 * workspace's evidence holds that no other active policy proves yet.
 */
export function policyTemplates(rows: {
  readonly evidence: readonly Evidence[];
  readonly evidenceControls: readonly EvidenceControl[];
  readonly policies: readonly Pick<Policy, "id" | "status">[];
  readonly policyControls: readonly PolicyControl[];
}): readonly PolicyTemplate[] {
  const active = new Set(
    rows.policies.filter((policy) => policy.status !== "archived").map((policy) => policy.id),
  );

  const used = new Set(
    rows.policyControls.flatMap((link) =>
      link.evidence_code !== null && active.has(link.policy_id) ? [link.evidence_code] : [],
    ),
  );

  return rows.evidence
    .filter(
      (item) =>
        item.code.startsWith(POLICY_ITEM_PREFIX) &&
        item.not_applicable_reason === null &&
        !used.has(item.code),
    )
    .toSorted((left, right) => itemNumber(left.code) - itemNumber(right.code))
    .map((item) => ({
      code: item.code,
      name: item.name,
      controlIds: rows.evidenceControls
        .filter((link) => link.evidence_id === item.id)
        .map((link) => link.control_id)
        .toSorted(),
    }));
}

/**
 * The controls a new policy links, with the template's item on the controls the template
 * brings and none on controls picked by hand.
 */
export function templateControls(template: PolicyTemplate | undefined, picked: readonly string[]) {
  const fromTemplate = new Set(template?.controlIds ?? []);

  return picked.map((control_id) => ({
    control_id,
    evidence_code: template && fromTemplate.has(control_id) ? template.code : null,
  }));
}
