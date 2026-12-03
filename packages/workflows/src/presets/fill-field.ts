import type { WorkflowPreset } from "../presets.ts";

/**
 * `fill-field` (spec 9.1): "Fill the rest" for an agent-filled custom field. A manual run with the
 * field's ID plans the records that have no value (or, with `refill`, an agent's value), oldest
 * first, fills them in batches of 10 with the `fill-field` skill, and reports the totals. Each
 * batch also returns `not_found`, the IDs of its records with no sourced answer, so the run's
 * "Not found" group names them. At most
 * one live run per field (`dedupe`).
 */

/** The most records the list tools return in one call: `plan` reads pages of this size. */
export const FILL_LIST_LIMIT = 200;

/** The most records one run fills: the `fill` step's `maxItems` and the cap in `plan`. */
export const FILL_MAX_ITEMS = 2000;

/**
 * `plan` reads every record of the field's entity that is not archived, oldest first, page by
 * page, and keeps the ones with no value (with `refill`, also the ones an agent set). That is the
 * rule the estimate before the run counts by (`GET /api/fields/:id/fill/estimate`), so the two
 * agree. It stops at one record more than `MAX_ITEMS` and fails, so a run never fills only part
 * of a list that is too long, and its output stays small.
 */
const PLAN_CODE = `// Read the field, then every record that needs a value: not archived, oldest first, page by page.
const LISTS: Record<string, [string, string]> = {
  company: ["list_companies", "companies"],
  contact: ["list_contacts", "contacts"],
  deal: ["list_deals", "deals"],
};

// Keep MAX_ITEMS equal to the fill step's maxItems. The plan stops when one more record needs a value.
const MAX_ITEMS = ${FILL_MAX_ITEMS};
const PAGE = ${FILL_LIST_LIMIT};

export default async function ({ inputs, comp }: Step) {
  const fieldId = inputs.manual?.field_id;
  const refill = inputs.manual?.refill === true;
  let field = null;

  for (const entity of Object.keys(LISTS)) {
    const { fields } = await comp.tools.list_fields({ entity });
    const found = fields.find((candidate: { id: string }) => candidate.id === fieldId);

    if (found) {
      field = { id: found.id, key: found.key, label: found.label, brief: found.brief, entity, agentFilled: found.agentFilled };
      break;
    }
  }

  if (!field) return comp.skip("The field is gone.");

  if (!field.agentFilled) return comp.skip("Agents may not fill this field.");

  if (!field.brief) return comp.skip("The field has no brief, so an agent cannot tell what counts as an answer.");

  const [tool, key] = LISTS[field.entity];
  const record_ids: string[] = [];
  let read = 0;
  let after: string | null = null;

  while (record_ids.length <= MAX_ITEMS) {
    const page = await comp.tools[tool]({ order: "oldest", limit: PAGE, ...(after ? { after } : {}) });
    const records: { id: string }[] = page[key];

    read += records.length;

    // Ten records at a time: read each record's value and who set it.
    for (let start = 0; start < records.length && record_ids.length <= MAX_ITEMS; start += 10) {
      const batch = records.slice(start, start + 10);
      const answers = await Promise.all(
        batch.map((record) => comp.tools.list_fields({ entity: field.entity, record_id: record.id })),
      );

      answers.forEach((answer, index) => {
        const value = answer.fields.find((candidate: { id: string }) => candidate.id === field.id);
        const empty = !value || value.value === null || value.value === "";
        const agentValue = value?.setBy === "agent";

        if (empty || (refill && agentValue)) record_ids.push(batch[index].id);
      });
    }

    if (!page.next) break;

    after = page.next;
  }

  if (record_ids.length > MAX_ITEMS)
    throw new Error(
      \`More than \${MAX_ITEMS} \${field.entity} records need "\${field.label}", more than one fill allows. An owner or admin can raise the limit: MAX_ITEMS in this step and maxItems in the fill step.\`,
    );

  comp.log(\`\${record_ids.length} of \${read} \${field.entity} records need "\${field.label}".\`);

  if (record_ids.length === 0) return comp.skip(\`No \${field.entity} records need "\${field.label}".\`);

  return {
    field: { id: field.id, key: field.key, label: field.label, entity: field.entity },
    record_ids,
    record_count: record_ids.length,
    refill,
  };
}
`;

const REPORT_CODE = `// Add up the batches and tell other workflows that the field was filled.
export default async function ({ inputs, comp }: Step) {
  let filled = 0;
  let unanswered = 0;

  for (const result of inputs.results ?? []) {
    if (!result) continue;

    filled += Number(result.filled) || 0;
    unanswered += Number(result.unanswered) || 0;
  }

  comp.emit("field.filled", inputs.field.id);

  return { filled, unanswered, failed_batches: inputs.failed };
}
`;

export const fillField: WorkflowPreset = {
  key: "fill-field",
  version: 3,
  name: "Fill a field",
  description:
    "Fills an agent-filled field on the records that have no value, ten records per agent session.",
  concurrency: 3,
  definition: {
    nodes: [
      {
        key: "plan",
        name: "Find the records to fill",
        label: "The field and its empty records",
        kind: "read",
        inputs: [],
        outputs: [
          { name: "field", description: "The field: id, key, label and entity." },
          { name: "record_ids", description: "The records with no value for the field." },
          { name: "record_count", description: "How many records need a value." },
          { name: "refill", description: "True when agent values are replaced too." },
        ],
        tools: [
          { kind: "comp", tool: "list_fields" },
          { kind: "comp", tool: "list_companies" },
          { kind: "comp", tool: "list_contacts" },
          { kind: "comp", tool: "list_deals" },
        ],
        code: PLAN_CODE,
        agent: null,
        each: null,
      },
      {
        key: "fill",
        name: "Fill the field",
        label: "Ten records per agent session",
        kind: "agent",
        inputs: [
          { name: "field", description: "The field to fill." },
          { name: "record_ids", description: "The records to fill." },
          { name: "refill", description: "True when agent values are replaced too." },
        ],
        outputs: [
          {
            name: "results",
            description: "Each batch's filled and unanswered counts and its not-found record IDs.",
          },
          { name: "succeeded", description: "Batches that finished." },
          { name: "failed", description: "Batches that failed." },
          { name: "total", description: "Batches in all." },
        ],
        tools: [],
        code: null,
        agent: {
          skill: "fill-field",
          task: 'Fill "{{inputs.field.label}}" (field id {{inputs.field.id}}) on these {{inputs.field.entity}} records: {{items}}. Replace values an agent set earlier: {{inputs.refill}}. Never change a value a member set. Return how many you filled, how many had no answer, and the IDs of the records with no answer.',
          returns: [
            { name: "filled", type: "number", description: "Records that got a value." },
            { name: "unanswered", type: "number", description: "Records with no sourced answer." },
            {
              name: "not_found",
              type: "list",
              description: "The IDs of the records with no sourced answer.",
            },
          ],
          permissionMode: "auto",
          timeout: "30m",
        },
        each: { from: "record_ids", batch: 10, maxItems: FILL_MAX_ITEMS, failWhen: "all" },
      },
      {
        key: "report",
        name: "Report the fill",
        label: "Emits field.filled",
        kind: "notify",
        inputs: [
          { name: "field", description: "The field that was filled." },
          { name: "results", description: "Each batch's counts." },
          { name: "failed", description: "Batches that failed." },
        ],
        outputs: [
          { name: "filled", description: "Records that got a value." },
          { name: "unanswered", description: "Records with no sourced answer." },
          { name: "failed_batches", description: "Batches that failed." },
        ],
        tools: [],
        code: REPORT_CODE,
        agent: null,
        each: null,
      },
    ],
    edges: [
      { from: "trigger", to: "plan" },
      { from: "plan", to: "fill" },
      { from: "fill", to: "report" },
      { from: "plan", to: "report" },
    ],
    triggers: [],
    manual: {
      input: [
        {
          name: "field_id",
          type: "string",
          description: "The field to fill (fdf_…).",
          required: true,
        },
        {
          name: "refill",
          type: "boolean",
          description: "Replace values an agent set earlier, after the brief changed.",
          required: false,
        },
      ],
      subject: { kind: "field", from: "field_id" },
      dedupe: true,
    },
  },
};
