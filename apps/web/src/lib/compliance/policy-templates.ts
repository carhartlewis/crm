import type { PolicyTemplateDetail, PolicyTemplateInfo } from "@comp/core/api";
import { queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import type { Policy } from "./rows.ts";

/**
 * Policy templates for New policy: the Markdown templates of `@comp/compliance/policy-templates`
 * (spec 9.4), read through the API. They change only with a deploy, so they never go stale in a
 * session and never sync. Picking one names the policy and gives "Draft it for me" its template.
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

/**
 * The templates a new policy can start from, in catalog order: every template whose name no
 * active policy has yet. An archived policy frees its name.
 */
export function templateChoices<T extends Pick<PolicyTemplateInfo, "name">>(
  templates: readonly T[],
  policies: readonly Pick<Policy, "name" | "status">[],
): readonly T[] {
  const taken = new Set(
    policies.flatMap((policy) => (policy.status === "archived" ? [] : [nameKey(policy.name)])),
  );

  return templates.filter((template) => !taken.has(nameKey(template.name)));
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
