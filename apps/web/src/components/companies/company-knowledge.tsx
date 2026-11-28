import type { Company } from "../../lib/companies.ts";
import { RecordKnowledge } from "../records/record-knowledge.tsx";
import { researchActive } from "../../lib/research-status.ts";

/**
 * A company's memory in its record sheet. A new company's website research arrives through sync
 * (ADR 0025, 0037), so nothing waits for it here.
 */
export function CompanyKnowledge({
  userId,
  workspaceId,
  company,
}: {
  userId: string;
  workspaceId: string;
  company: Company;
}) {
  return (
    <RecordKnowledge
      userId={userId}
      workspaceId={workspaceId}
      target={{ companyId: company.id }}
      subject={company.name}
      researching={researchActive(company)}
    />
  );
}
