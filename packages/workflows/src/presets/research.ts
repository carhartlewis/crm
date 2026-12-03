import type { WorkflowPreset } from "../presets.ts";

/**
 * The research presets (spec 5.4 and the presets table in 10): `load` reads the record and skips
 * it when there is nothing to do, `research` is a `comp` agent session with the kind's research
 * skill, and `announce` emits `<kind>.researched`. An event starts each one; a manual run with the
 * record's ID starts it again (the cut-over runs one for every record still `pending`).
 */

type ResearchKind = "company" | "contact" | "deal";

const DAY_MS = 86_400_000;

/** How recent a research run must be for `load` to skip the record. */
export const RESEARCH_FRESH_DAYS = 30;

interface KindText {
  readonly tool: "get_company" | "get_contact" | "get_deal";
  /** The fields `load` hands on, after the ID. */
  readonly fields: readonly {
    readonly port: string;
    readonly read: string;
    readonly description: string;
  }[];
  readonly label: string;
  readonly task: string;
  readonly concurrency: number;
}

const KINDS: Readonly<Record<ResearchKind, KindText>> = {
  company: {
    tool: "get_company",
    fields: [
      { port: "name", read: "record.name", description: "The company's name." },
      {
        port: "domain",
        read: "record.domain ?? null",
        description: "The company's website domain, or null.",
      },
    ],
    label: "The company that was created",
    task: "Research the company {{inputs.name}} (domain: {{inputs.domain}}, id: {{inputs.company_id}}). Follow the research-company skill: fill its fields, save what you learn and write its brief. Then return outcome (complete, nothing_found or failed) and a one-sentence summary.",
    concurrency: 25,
  },
  contact: {
    tool: "get_contact",
    fields: [
      { port: "name", read: "record.name", description: "The contact's name." },
      { port: "email", read: "record.email ?? null", description: "The contact's email, or null." },
      {
        port: "company_name",
        read: "record.companyName ?? null",
        description: "The contact's company, or null.",
      },
    ],
    label: "The contact that was created",
    task: "Research the contact {{inputs.name}} (email: {{inputs.email}}, company: {{inputs.company_name}}, id: {{inputs.contact_id}}). Follow the research-contact skill: fill their fields, find their photo and write their brief. Then return outcome (complete, nothing_found or failed) and a one-sentence summary.",
    concurrency: 10,
  },
  deal: {
    tool: "get_deal",
    fields: [
      { port: "name", read: "record.name", description: "The deal's name." },
      {
        port: "company_name",
        read: "record.companyName ?? null",
        description: "The deal's company, or null.",
      },
    ],
    label: "The deal that was created",
    task: "Research the deal {{inputs.name}} (company: {{inputs.company_name}}, id: {{inputs.deal_id}}). Follow the research-deal skill: fill its fields and write its brief. Then return outcome (complete, nothing_found or failed) and a one-sentence summary.",
    concurrency: 2,
  },
};

function loadCode(kind: ResearchKind, text: KindText): string {
  const idPort = `${kind}_id`;
  const fields = text.fields.map((field) => `    ${field.port}: ${field.read},`).join("\n");

  return `// Read the ${kind}. Skip it when it is archived. An event skips it too when it was researched in
// the last ${RESEARCH_FRESH_DAYS} days; a manual run is a request to research it again, so it runs.
export default async function ({ inputs, comp }: Step) {
  const id = inputs.event?.subjectId ?? inputs.manual?.${idPort};

  if (!id) return comp.skip("The run names no ${kind}.");

  const record = await comp.tools.${text.tool}({ id });

  if (record.archivedAt) return comp.skip("The ${kind} is archived.");

  const researchedAt = record.enrichedAt ? Date.parse(record.enrichedAt) : Number.NaN;

  if (inputs.event && Date.now() - researchedAt < ${RESEARCH_FRESH_DAYS} * ${DAY_MS})
    return comp.skip("The ${kind} was researched in the last ${RESEARCH_FRESH_DAYS} days.");

  return {
    ${idPort}: record.id,
${fields}
  };
}
`;
}

/**
 * The engine owns the record's `enrichment_status` (spec 5.4): it mirrors the run. So `announce`
 * turns the agent's outcome into the run's end: `complete` succeeds, `nothing_found` skips and
 * `failed` fails the run with the agent's summary.
 */
function announceCode(kind: ResearchKind): string {
  return `// Tell other workflows that research finished. "Nothing found" ends the run as skipped; "failed" fails it.
export default async function ({ inputs, comp }: Step) {
  if (inputs.outcome === "failed") throw new Error(inputs.summary || "Research could not finish.");

  comp.emit("${kind}.researched", inputs.${kind}_id);

  if (inputs.outcome === "nothing_found") return comp.skip(inputs.summary || "Research found nothing.");

  return { ${kind}_id: inputs.${kind}_id, outcome: inputs.outcome, summary: inputs.summary };
}
`;
}

function researchPreset(kind: ResearchKind): WorkflowPreset {
  const text = KINDS[kind];
  const idPort = `${kind}_id`;
  const idDescription = `The ${kind}'s ID.`;

  const loadOutputs = [
    { name: idPort, description: idDescription },
    ...text.fields.map((field) => ({ name: field.port, description: field.description })),
  ];

  const returns = [
    {
      name: "outcome",
      type: "string",
      description:
        "complete when research found something, nothing_found when it found nothing, failed when it could not finish.",
    },
    { name: "summary", type: "string", description: "One sentence on what research found." },
  ] as const;

  return {
    key: `research-${kind}`,
    version: 2,
    name: `Research new ${kind === "company" ? "companies" : `${kind}s`}`,
    description: `When a ${kind} is created, an agent researches it, fills its fields and writes its brief.`,
    concurrency: text.concurrency,
    definition: {
      nodes: [
        {
          key: "load",
          name: `Read the ${kind}`,
          label: text.label,
          kind: "read",
          inputs: [],
          outputs: loadOutputs,
          tools: [{ kind: "comp", tool: text.tool }],
          code: loadCode(kind, text),
          agent: null,
          each: null,
        },
        {
          key: "research",
          name: `Research the ${kind}`,
          label: `The research-${kind} skill`,
          kind: "agent",
          inputs: loadOutputs,
          outputs: returns.map(({ name, description }) => ({ name, description })),
          tools: [],
          code: null,
          agent: {
            skill: `research-${kind}`,
            task: text.task,
            returns: [...returns],
            permissionMode: "auto",
            timeout: "30m",
          },
          each: null,
        },
        {
          key: "announce",
          name: "Announce the research",
          label: `Emits ${kind}.researched`,
          kind: "notify",
          inputs: [
            { name: idPort, description: idDescription },
            { name: "outcome", description: "What research found." },
            { name: "summary", description: "One sentence on what research found." },
          ],
          outputs: [
            { name: idPort, description: idDescription },
            { name: "outcome", description: "What research found." },
            { name: "summary", description: "One sentence on what research found." },
          ],
          tools: [],
          code: announceCode(kind),
          agent: null,
          each: null,
        },
      ],
      edges: [
        { from: "trigger", to: "load" },
        { from: "load", to: "research" },
        { from: "research", to: "announce" },
        { from: "load", to: "announce" },
      ],
      triggers: [{ type: "event", event: `${kind}.created`, enabled: true }],
      manual: {
        input: [
          { name: idPort, type: "string", description: `The ${kind} to research.`, required: true },
        ],
        subject: { kind, from: idPort },
        dedupe: true,
      },
    },
  };
}

export const researchCompany = researchPreset("company");
export const researchContact = researchPreset("contact");
export const researchDeal = researchPreset("deal");
