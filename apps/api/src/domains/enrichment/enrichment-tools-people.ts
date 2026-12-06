import {
  cleanDomain,
  cleanEmail,
  cleanText,
  emailVerdict,
  linkedinProfileUrl,
  peopleRows,
  type PersonRow,
  personProfile,
  phoneType,
  phoneVerdict,
  type TregBody,
} from "@comp/core/enrichment";
import { contactPhotoSource } from "@comp/core/storage";
import type { CallUsage } from "@comp/core/usage";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { type AgentTool, answer, refuse, tool } from "../comp-tools/agent-tool.ts";
import { type EnrichmentCaller, NotAMember } from "./enrichment.ts";
import type { EnrichmentToolDeps } from "./enrichment-tools.ts";
import {
  enough,
  failed,
  given,
  identity,
  Identity,
  Limit,
  NOT_ENOUGH,
  nothing,
  type relayFor,
  SEARCH_LIMIT,
  Text,
} from "./enrichment-tools-shared.ts";

/** The people tools: search, emails, phones, profiles and photos (ADR 0027). */

export function peopleEnrichmentTools(
  deps: EnrichmentToolDeps,
  caller: EnrichmentCaller,
  relay: ReturnType<typeof relayFor>,
): AgentTool[] {
  /** Marks rows already in the CRM, so the agent and the chat don't add them twice. */
  const withComp = Effect.fnUntraced(function* (rows: readonly PersonRow[]) {
    const emails = rows.flatMap((row) => (row.email ? [row.email] : []));
    const linkedinUrls = rows.flatMap((row) => (row.linkedinUrl ? [row.linkedinUrl] : []));

    const found =
      emails.length + linkedinUrls.length > 0
        ? yield* deps.matches(caller.workspaceId, emails, linkedinUrls)
        : [];

    return rows.map((row) => ({
      ...row,
      contactId:
        found.find(
          (contact) =>
            (row.email !== null && contact.email === row.email) ||
            (row.linkedinUrl !== null && contact.linkedinUrl === row.linkedinUrl),
        )?.contactId ?? null,
    }));
  });

  return [
    tool(
      {
        name: "find_people",
        description: `Find people by a description, or at a company. Use \`q\` for a brief in words ("heads of finance at Series B fintechs in London"), \`company_domain\` for everyone at a company (with \`title\` for one role there), or \`full_name\` for one person. Rows are directory listings: check each row's title, company and summary against the brief and drop the ones that don't fit, and verify an email before anyone writes to it. \`contactId\` is set when the person is already in the CRM. Billed per row, so ask for about 1.5× the people you need (at most ${SEARCH_LIMIT}); pass \`cursor\` for more.`,
        readOnly: true,
        input: Schema.Struct({
          q: Text("The people in words: role, seniority, industry, place, audience."),
          company_domain: Text("Their employer's domain, such as stripe.com."),
          title: Text("A job title, such as Head of Tax."),
          full_name: Text("One person's name."),
          country: Text("An ISO country code, such as GB."),
          location: Text("A place spelled out, such as 'London, United Kingdom'."),
          keywords: Schema.optional(Schema.Array(Schema.String)).annotate({
            description: "Skills or topics the person must match.",
          }),
          limit: Limit,
          cursor: Text("The previous answer's nextCursor, for the next page."),
        }),
      },
      (input) => {
        const body = {
          q: given(input.q),
          company_domain: cleanDomain(input.company_domain) ?? undefined,
          title: given(input.title),
          full_name: given(input.full_name),
          country: given(input.country),
          location: given(input.location),
          cursor: given(input.cursor),
          keywords: input.keywords?.length ? input.keywords.slice(0, 10) : undefined,
          limit: input.limit ?? 15,
        } satisfies TregBody;

        if (!body.q && !body.company_domain && !body.title && !body.full_name) {
          return Effect.succeed(
            refuse("Describe the people (q), or give a company domain, a title or a name."),
          );
        }

        return relay({ contract: "people.search", body }, ({ answer: found, usage }) =>
          withComp(peopleRows(found.output)).pipe(
            Effect.map((people) => ({
              count: people.length,
              people,
              nextCursor: cleanText(found.output?.next_cursor, 2000),
              usage,
            })),
          ),
        );
      },
    ),
    tool(
      {
        name: "find_email",
        description:
          "Find someone's work email from their full name and company domain, or their LinkedIn URL. The address is checked in the same call: `status` is valid (accepts mail), catch_all (the domain accepts any address), risky, unknown or invalid. To save it on a contact, record it as an `email` fact; the CRM keeps only checked addresses.",
        readOnly: true,
        input: Schema.Struct({
          full_name: Text("Their full name."),
          domain: Text("Their company's website domain, such as acme.com."),
          linkedin_url: Text("Their LinkedIn profile URL."),
        }),
      },
      (input) => {
        const body = identity(input);

        if (!body.linkedin_url && !(body.full_name && body.domain)) {
          return Effect.succeed(
            refuse("Give a full name with the company's domain, or a LinkedIn URL."),
          );
        }

        return relay(
          { contract: "people.email.find", body: { ...body, email: undefined }, verify: true },
          ({ answer: found, usage }) => {
            const email = cleanEmail(found.output?.email);

            if (!email) return nothing(usage, "No work email was found.");

            return {
              found: true,
              email,
              status: found.check ? emailVerdict(found.check.verdict) : "unknown",
              // A LinkedIn-only source can return a former employer's address.
              sameDomain: found.domainMatch,
              usage,
            };
          },
        );
      },
    ),
    tool(
      {
        name: "verify_email",
        description:
          "Check whether an email address accepts mail: `status` is valid, catch_all, risky, unknown or invalid. Use it before anyone writes to an address that wasn't checked.",
        readOnly: true,
        input: Schema.Struct({ email: Schema.String }),
      },
      (input) => {
        const email = cleanEmail(input.email);

        if (!email) return Effect.succeed(refuse("Give a full email address."));

        return relay(
          { contract: "people.email.verify", body: { email } },
          ({ answer: found, usage }) => ({
            email,
            status: emailVerdict(found.output?.status),
            usage,
          }),
        );
      },
    ),
    tool(
      {
        name: "find_phone",
        description:
          "Find someone's phone number from their LinkedIn URL (best), work email, or full name with company domain. The line is checked in the same call: `status` is live, dead or unchecked (no country code). To save it on a contact, record it as a `phone` fact with its `type`.",
        readOnly: true,
        input: Schema.Struct(Identity),
      },
      (input) => {
        const body = identity(input);

        if (!enough(body)) return Effect.succeed(refuse(NOT_ENOUGH));

        return relay(
          { contract: "people.phone.find", body, verify: true },
          ({ answer: found, usage }) => {
            const phone = cleanText(found.output?.phone, 40);

            if (!phone) return nothing(usage, "No phone number was found.");

            return {
              found: true,
              phone,
              status: phoneVerdict(found.check),
              type: phoneType(found.output?.line_type),
              usage,
            };
          },
        );
      },
    ),
    tool(
      {
        name: "enrich_person",
        description:
          "Look a person up from their work email, LinkedIn URL, or full name with company domain: name, title, employer and its domain, location and LinkedIn URL. Use the result only when the employer fits what the CRM knows.",
        readOnly: true,
        input: Schema.Struct(Identity),
      },
      (input) => {
        const body = identity(input);

        if (!enough(body)) return Effect.succeed(refuse(NOT_ENOUGH));

        return relay({ contract: "people.enrich", body }, ({ answer: found, usage }) => {
          const person = personProfile(found);

          return person
            ? { found: true, ...person, usage }
            : nothing(usage, "No profile was found.");
        });
      },
    ),
    tool(
      {
        name: "linkedin_profile",
        description:
          "Read a LinkedIn member's public profile from their profile URL: name, headline, location, about, and their photo (`photoUrl`) when the profile has one.",
        readOnly: true,
        input: Schema.Struct({ linkedin_url: Schema.String }),
      },
      (input) => {
        const linkedin = linkedinProfileUrl(input.linkedin_url);

        if (!linkedin)
          return Effect.succeed(refuse("Give a LinkedIn profile URL (linkedin.com/in/…)."));

        return relay(
          {
            contract: "linkedin.user.profile",
            body: { linkedin_url: linkedin },
            prefer: ["brightdata"],
          },
          ({ answer: found, usage }) => {
            const person = personProfile(found);

            return person
              ? { found: true, ...person, linkedinUrl: person.linkedinUrl ?? linkedin, usage }
              : nothing(usage, "The profile couldn't be read.");
          },
        );
      },
    ),
    tool(
      {
        name: "find_photo",
        description:
          "Find a person's photo: from their LinkedIn profile first, then from public profile data. Pass their LinkedIn URL (best), work email, and name with company domain. Record the `photoUrl` as an `image_url` fact; it is copied into the CRM.",
        readOnly: true,
        input: Schema.Struct(Identity),
      },
      Effect.fnUntraced(function* (input) {
        const body = identity(input);
        let usage: CallUsage | null = null;

        if (body.linkedin_url) {
          const profile = yield* Effect.exit(
            deps.enrichment.call(caller, {
              contract: "linkedin.user.profile",
              body: { linkedin_url: body.linkedin_url },
              prefer: ["brightdata"],
            }),
          );

          if (Exit.isSuccess(profile)) {
            usage = profile.value.usage;

            if (profile.value.answer.photoUrl) {
              return answer({
                found: true,
                photoUrl: profile.value.answer.photoUrl,
                source: "LinkedIn profile",
                usage,
              });
            }
          } else {
            const error = Cause.findErrorOption(profile.cause);

            if (Option.isSome(error) && error.value instanceof NotAMember)
              return failed(error.value);
            // Otherwise public profile data may still have a photo.
          }
        }

        const [first = "", ...rest] = (body.full_name ?? "").split(/\s+/);

        const person = deps.web
          ? yield* deps.web
              .findPerson({
                email: body.email ?? null,
                profileUrls: body.linkedin_url ? [body.linkedin_url] : [],
                firstName: first || null,
                lastName: rest.join(" ") || null,
                companyDomain: body.domain ?? null,
              })
              .pipe(Effect.catch(() => Effect.succeed(null)))
          : null;

        const photoUrl = person?.avatarUrl ? contactPhotoSource(person.avatarUrl) : null;

        return answer(
          photoUrl
            ? { found: true, photoUrl, source: "public profile data", usage }
            : { found: false, note: "No photo was found.", usage },
        );
      }),
    ),
  ];
}
