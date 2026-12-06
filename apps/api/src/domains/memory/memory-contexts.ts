/**
 * The briefs Supermemory reads a memory's sources with. It keeps only what the context calls
 * worth remembering. Naming public facts matters: with only relationship facts in the brief,
 * website research about a company yields few or none.
 */
import type { CompanyRow, ContactRow, DealRow, WorkspaceRow } from "./memory-directory.ts";

/** Branding gets its own source, so research about the business stays short. */
export const BRANDING_SOURCE = "website-branding";

const BRAND_FACTS =
  "Remember brand guidelines as concrete facts about this company. Preserve exact palette values, logo variants and asset URLs, font families, weights and files, type scale, spacing, shadows, component styles and taglines. Attribute observed design choices to the website.";

export function workspaceContext(workspace: WorkspaceRow) {
  return `Memory of ${workspace.name} (${workspace.website}), the company that uses this Comp AI workspace. Remember every concrete fact about ${workspace.name} as its own memory: what it does and sells, its industry, locations, people and their roles, customers, products, pricing, tools and ways of working. Public facts from its website are worth remembering. ${BRAND_FACTS}`;
}

export function companyContext(workspace: WorkspaceRow | null, company: CompanyRow) {
  const owner = workspace?.name ?? "the workspace";
  const site = company.domain ? ` (${company.domain})` : "";

  return `Memory of ${company.name}${site}, a customer, prospect or partner that ${owner} tracks in Comp AI. Remember every concrete fact about ${company.name} as its own memory: what it does and sells, its industry, locations and offices, people and their roles, customers, portfolio or partners, products, size and contact details, and its needs, deals, tools, decisions and history with ${owner}. Public facts from its website are worth remembering. ${BRAND_FACTS}`;
}

export function contactContext(workspace: WorkspaceRow | null, contact: ContactRow) {
  const owner = workspace?.name ?? "the workspace";
  const role = [contact.title, contact.companyName].filter(Boolean).join(" at ");
  const about = role ? ` (${role})` : "";

  return `Memory of ${contact.name}${about}, a person that ${owner} tracks in Comp AI. Remember every concrete fact about ${contact.name} as its own memory: their role, team and responsibilities, background, location, how they like to be contacted, what they care about, their needs, objections and decisions, and their history with ${owner}.`;
}

export function dealContext(workspace: WorkspaceRow | null, deal: DealRow) {
  const owner = workspace?.name ?? "the workspace";
  const company = deal.companyName ? ` with ${deal.companyName}` : "";

  return `Memory of the deal "${deal.name}"${company}, which ${owner} tracks in Comp AI. Remember every concrete fact about this deal as its own memory: what is being bought and why, scope, pricing and budget, timeline, decision makers and process, competitors, risks, objections, next steps and agreements.`;
}
