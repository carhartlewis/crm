import type { PolicyTemplateDetail, PolicyTemplateInfo } from "@comp/core/api";
import { queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import type { Evidence, EvidenceControl, Policy } from "./rows.ts";

/**
 * Policy templates for New policy: the Markdown templates of `@comp/compliance/policy-templates`
 * (spec 9.4), read through the API. They change only with a deploy, so they never go stale in a
 * session and never sync. Each serves items of the SCF evidence request list (`E-GOV-01.16`
 * Identification & Authentication Policy, …), and the picker offers the ones the workspace's
 * frameworks ask for. Picking one names the policy, links the controls its items prove, with the
 * item as each link's evidence code, so the published policy proves it (spec 9.8), and gives
 * "Draft it for me" its template. Pure, so tested.
 */

export const policyTemplateKeys = {
  all: ["policy-templates"] as const,
  detail: (key: string) => [...policyTemplateKeys.all, key] as const,
};

export const policyTemplatesQuery = queryOptions({
  queryKey: policyTemplateKeys.all,
  queryFn: () => request<readonly PolicyTemplateInfo[]>("/api/policy-templates"),
  staleTime: Number.POSITIVE_INFINITY,
});

/** One template with its Markdown body. */
export const policyTemplateQuery = (key: string) =>
  queryOptions({
    queryKey: policyTemplateKeys.detail(key),
    queryFn: () =>
      request<PolicyTemplateDetail>(`/api/policy-templates/${encodeURIComponent(key)}`),
    staleTime: Number.POSITIVE_INFINITY,
  });

const nameKey = (name: string) => name.trim().toLowerCase();

/** The workspace's applicable evidence items and their controls, from the synced rows. */
export interface EvidenceRows {
  readonly evidence: readonly Pick<Evidence, "id" | "code" | "not_applicable_reason">[];
  readonly evidenceControls: readonly Pick<EvidenceControl, "evidence_id" | "control_id">[];
}

/**
 * The templates a new policy can start from, in catalog order: every template one of whose
 * items the workspace's frameworks ask for (an applicable evidence item), and whose name no
 * active policy has yet. An archived policy frees its name.
 */
export function templateChoices<T extends Pick<PolicyTemplateInfo, "name" | "evidence">>(
  templates: readonly T[],
  policies: readonly Pick<Policy, "name" | "status">[],
  rows: Pick<EvidenceRows, "evidence">,
): readonly T[] {
  const taken = new Set(
    policies.flatMap((policy) => (policy.status === "archived" ? [] : [nameKey(policy.name)])),
  );

  const asked = new Set(
    rows.evidence.flatMap((item) => (item.not_applicable_reason === null ? [item.code] : [])),
  );

  return templates.filter(
    (template) =>
      !taken.has(nameKey(template.name)) && template.evidence.some((code) => asked.has(code)),
  );
}

/** What a template links: its items' controls, and the item each control proves. */
export interface TemplateLinks {
  /** The workspace controls the template's items prove, by id, sorted. */
  readonly controlIds: readonly string[];
  /** The evidence code each of those controls proves: its first item that serves it. */
  readonly codes: ReadonlyMap<string, string>;
}

const NO_LINKS: TemplateLinks = { controlIds: [], codes: new Map() };

/** The controls a template's applicable items prove in this workspace. */
export function templateLinks(
  template: Pick<PolicyTemplateInfo, "evidence"> | undefined,
  rows: EvidenceRows,
): TemplateLinks {
  if (!template) return NO_LINKS;

  const codes = new Map<string, string>();

  for (const code of template.evidence) {
    const item = rows.evidence.find(
      (entry) => entry.code === code && entry.not_applicable_reason === null,
    );

    if (!item) continue;

    for (const link of rows.evidenceControls) {
      if (link.evidence_id === item.id && !codes.has(link.control_id)) {
        codes.set(link.control_id, code);
      }
    }
  }

  return { controlIds: [...codes.keys()].toSorted(), codes };
}

/**
 * The controls a new policy links, with the template's item on the controls the template
 * brings and none on controls picked by hand.
 */
export function templateControls(links: TemplateLinks, picked: readonly string[]) {
  return picked.map((control_id) => ({
    control_id,
    evidence_code: links.codes.get(control_id) ?? null,
  }));
}

/**
 * The name after a template is picked: the template's name, unless the member typed their own
 * (a name that is empty or still the last template's is not their own).
 */
export function templatedName(
  typed: string,
  previous: Pick<PolicyTemplateInfo, "name"> | undefined,
  chosen: Pick<PolicyTemplateInfo, "name"> | undefined,
) {
  return !typed.trim() || typed === previous?.name ? (chosen?.name ?? "") : typed;
}
