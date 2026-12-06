/**
 * A contact brief or a deal brief as Markdown for memory (ADR 0024, 0029): the record's research
 * source. Pure: the caller gives the date.
 */

type Line = string | null | undefined;

/**
 * Markdown for memory: a heading, the narrative, then one line per labelled value and one nested
 * list per labelled list it has. Empty parts are left out.
 */
function researchText(
  heading: string,
  narrative: string,
  parts: {
    readonly values: readonly (readonly [string, Line])[];
    readonly lists: readonly (readonly [string, readonly string[] | undefined])[];
  },
  date: Date,
) {
  const values = parts.values.flatMap(([label, value]) => {
    const text = value?.trim();

    return text ? [`- ${label}: ${text}`] : [];
  });

  const lists = parts.lists.flatMap(([label, list]) => {
    const items = (list ?? []).map((item) => item.trim()).filter(Boolean);

    return items.length > 0 ? [`- ${label}:`, ...items.map((item) => `  - ${item}`)] : [];
  });

  return [
    `# ${heading}`,
    `Researched on ${date.toISOString().slice(0, 10)}.`,
    "",
    narrative.trim(),
    "",
    ...values,
    ...lists,
  ]
    .join("\n")
    .trim();
}

export interface ContactBriefInput {
  readonly narrative: string;
  readonly current_role?: Line;
  readonly tenure?: Line;
  readonly previous_roles?:
    | readonly { readonly title: string; readonly company: string; readonly years?: Line }[]
    | undefined;
  readonly seniority?: Line;
  readonly function?: Line;
  readonly location?: Line;
  readonly source_url?: Line;
}

/** A contact brief as the contact's research source in memory. */
export const contactResearch = (input: ContactBriefInput, date: Date) =>
  researchText(
    "Profile research",
    input.narrative,
    {
      values: [
        ["Current role", input.current_role],
        ["Tenure", input.tenure],
        ["Seniority", input.seniority],
        ["Function", input.function],
        ["Location", input.location],
        ["Source", input.source_url],
      ],
      lists: [
        [
          "Previous roles",
          (input.previous_roles ?? []).map((role) =>
            [`${role.title} at ${role.company}`, role.years ? `(${role.years})` : ""]
              .join(" ")
              .trim(),
          ),
        ],
      ],
    },
    date,
  );

export interface DealBriefInput {
  readonly narrative: string;
  readonly why_now?: Line;
  readonly needs?: readonly string[] | undefined;
  readonly buying_group?: readonly string[] | undefined;
  readonly competitors?: readonly string[] | undefined;
  readonly risks?: readonly string[] | undefined;
  readonly open_questions?: readonly string[] | undefined;
  readonly next_steps?: readonly string[] | undefined;
  readonly sources?: readonly string[] | undefined;
}

/** A deal brief as the deal's research source in memory. */
export const dealResearch = (input: DealBriefInput, date: Date) =>
  researchText(
    "Deal research",
    input.narrative,
    {
      values: [["Why now", input.why_now]],
      lists: [
        ["Needs", input.needs],
        ["Buying group", input.buying_group],
        ["Competitors and current tools", input.competitors],
        ["Risks", input.risks],
        ["Open questions", input.open_questions],
        ["Next steps", input.next_steps],
        ["Sources", input.sources],
      ],
    },
    date,
  );
