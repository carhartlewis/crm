import { cleanDomain, companyProfile, companyRows, type TregBody } from "@comp/core/enrichment";
import { Effect, Schema } from "effect";
import { type AgentTool, refuse, tool } from "../comp-tools/agent-tool.ts";
import { given, Limit, nothing, type relayFor, Text } from "./enrichment-tools-shared.ts";

/** The company tools: profiles, search and look-alikes (ADR 0027). */

export function companyEnrichmentTools(relay: ReturnType<typeof relayFor>): AgentTool[] {
  return [
    tool(
      {
        name: "enrich_company",
        description:
          "Look a company up from its domain (best), name or LinkedIn URL: description, industry, headcount, founded year, location and LinkedIn URL.",
        readOnly: true,
        input: Schema.Struct({
          domain: Text("Such as acme.com."),
          name: Text("Its name, when there is no domain."),
          linkedin_url: Text("Its LinkedIn company page."),
        }),
      },
      (input) => {
        const domain = cleanDomain(input.domain);
        const linkedin = given(input.linkedin_url);

        // The best identity only: one company is one cached question.
        const body = {
          domain: domain ?? undefined,
          linkedin_url: domain ? undefined : linkedin,
          name: domain || linkedin ? undefined : given(input.name),
        } satisfies TregBody;

        if (!body.domain && !body.linkedin_url && !body.name) {
          return Effect.succeed(refuse("Give the company's domain, name or LinkedIn page."));
        }

        return relay({ contract: "companies.enrich", body }, ({ answer: found, usage }) => {
          const company = companyProfile(found.output);

          return company
            ? { found: true, ...company, usage }
            : nothing(usage, "No company profile was found.");
        });
      },
    ),
    tool(
      {
        name: "find_companies",
        description:
          "Find companies by a description in words, a name, an industry, a technology they use, or a domain. Billed per row.",
        readOnly: true,
        input: Schema.Struct({
          q: Text("The companies in words."),
          name: Text("A company name."),
          industry: Text("Such as Fintech."),
          technology: Text("A technology they use, such as Snowflake."),
          domain: Text("A domain."),
          country: Text("An ISO country code."),
          limit: Limit,
        }),
      },
      (input) => {
        const body = {
          q: given(input.q),
          name: given(input.name),
          industry: given(input.industry),
          technology: given(input.technology),
          domain: cleanDomain(input.domain) ?? undefined,
          country: given(input.country),
          limit: input.limit ?? 10,
        } satisfies TregBody;

        if (!body.q && !body.name && !body.industry && !body.technology && !body.domain) {
          return Effect.succeed(
            refuse("Describe the companies or give a name, industry, technology or domain."),
          );
        }

        return relay({ contract: "companies.search", body }, ({ answer: found, usage }) => {
          const companies = companyRows(found.output);

          return { count: companies.length, companies, usage };
        });
      },
    ),
    tool(
      {
        name: "similar_companies",
        description: "Find companies like one you know, from its domain.",
        readOnly: true,
        input: Schema.Struct({ domain: Schema.String }),
      },
      (input) => {
        const domain = cleanDomain(input.domain);

        if (!domain) return Effect.succeed(refuse("Give a domain, such as acme.com."));

        return relay(
          { contract: "companies.similar", body: { domain } },
          ({ answer: found, usage }) => {
            const companies = companyRows(found.output);

            return { count: companies.length, companies, usage };
          },
        );
      },
    ),
  ];
}
