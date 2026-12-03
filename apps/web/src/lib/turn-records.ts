import { Option, Schema } from "effect";
import { type ToolCallResult, toolPayload } from "./tool-results.ts";

/** The CRM kinds older tool calls name (spec 4.10: they left the app). */
type RecordKind = "company" | "contact" | "deal";

/**
 * The CRM records a turn's tool calls touched, read from the calls themselves rather than from
 * the model's words: a write or read shows its record as a chip on its step, and the reply's
 * names for these records open them. Pure, so tested.
 */

export interface TurnRecord {
  readonly kind: RecordKind;
  readonly id: string;
  /** The record's name when the call says it; an update that renames nothing doesn't. */
  readonly name: string | undefined;
}

interface Call extends ToolCallResult {
  readonly input?: ToolCallResult["output"];
}

const WRITE = /(?:^|__)comp__(create|update|get)_(company|contact|deal)$/;
const LIST = /(?:^|__)comp__list_(companies|contacts|deals)$/;

const Answer = Schema.Struct({ id: Schema.String, name: Schema.optional(Schema.String) });

const NamedInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  first_name: Schema.optional(Schema.String),
  last_name: Schema.optional(Schema.NullOr(Schema.String)),
});

/** A record's company as reads and list rows give it (`companyId`, `companyName`). */
const CompanyOf = Schema.Struct({
  companyId: Schema.optional(Schema.NullOr(Schema.String)),
  companyName: Schema.optional(Schema.NullOr(Schema.String)),
});

const Row = Schema.Struct({ id: Schema.String, name: Schema.String, ...CompanyOf.fields });

const decodeCompanyOf = Schema.decodeUnknownOption(CompanyOf);

const decodeAnswer = Schema.decodeUnknownOption(Answer);

const decodeInput = Schema.decodeUnknownOption(NamedInput);

const Rows = Schema.Array(Row);

/** A tool's answer, as `toolPayload` reads it. */
type Payload = ReturnType<typeof toolPayload>;

const decodeCompanyRows = Schema.decodeUnknownOption(Schema.Struct({ companies: Rows }));

const decodeContactRows = Schema.decodeUnknownOption(Schema.Struct({ contacts: Rows }));

const decodeDealRows = Schema.decodeUnknownOption(Schema.Struct({ deals: Rows }));

/** The record kind a write tool's name ends with (`create_deal` → `deal`). */
function writeKind(name: string): RecordKind | null {
  switch (WRITE.exec(name)?.[2]) {
    case "company":
      return "company";
    case "contact":
      return "contact";
    case "deal":
      return "deal";
    default:
      return null;
  }
}

/** A list call's rows with their kind, or null for any other call. */
function listRows(
  name: string,
  payload: Payload,
): { readonly kind: RecordKind; readonly rows: readonly (typeof Row.Type)[] } | null {
  switch (LIST.exec(name)?.[1]) {
    case "companies":
      return {
        kind: "company",
        rows: Option.getOrNull(decodeCompanyRows(payload))?.companies ?? [],
      };
    case "contacts":
      return {
        kind: "contact",
        rows: Option.getOrNull(decodeContactRows(payload))?.contacts ?? [],
      };
    case "deals":
      return { kind: "deal", rows: Option.getOrNull(decodeDealRows(payload))?.deals ?? [] };
    default:
      return null;
  }
}

/** The name a create or update call gave its record: `name`, or a contact's first and last. */
function inputName(input: Call["input"]) {
  return Option.match(decodeInput(input), {
    onNone: () => undefined,
    onSome: (named) =>
      named.name?.trim() ||
      [named.first_name, named.last_name].filter(Boolean).join(" ").trim() ||
      undefined,
  });
}

/** The record a finished create, update or get call acted on, or null for any other call. */
export function callRecord(call: Call): TurnRecord | null {
  if (call.state !== "completed") return null;

  const kind = writeKind(call.name);

  if (!kind) return null;

  return Option.match(decodeAnswer(toolPayload(call.output)), {
    onNone: () => null,
    onSome: (answer) => ({
      kind,
      id: answer.id,
      name: answer.name?.trim() || inputName(call.input),
    }),
  });
}

/** The company a read or a list row names (a contact's or a deal's), or null. */
function companyOf(company: typeof CompanyOf.Type | null): TurnRecord | null {
  const name = company?.companyName?.trim();

  return company?.companyId && name ? { kind: "company", id: company.companyId, name } : null;
}

/**
 * The records a read's answer names besides its own: a contact's or a deal's company, a company's
 * people and deals, a contact's deals, a deal's people, and their companies.
 */
function relatedRecords(payload: Payload): TurnRecord[] {
  const contacts = Option.getOrNull(decodeContactRows(payload))?.contacts ?? [];
  const deals = Option.getOrNull(decodeDealRows(payload))?.deals ?? [];

  return [
    companyOf(Option.getOrNull(decodeCompanyOf(payload))),
    ...contacts.flatMap((row) => [
      { kind: "contact" as const, id: row.id, name: row.name.trim() },
      companyOf(row),
    ]),
    ...deals.flatMap((row) => [
      { kind: "deal" as const, id: row.id, name: row.name.trim() },
      companyOf(row),
    ]),
  ].filter((record) => record !== null);
}

/**
 * Every record the calls touched, listed or named (a contact's company, a company's deals), once
 * each, with the first name a call gave it.
 */
export function turnRecords(calls: readonly Call[]): TurnRecord[] {
  const byId = new Map<string, TurnRecord>();

  const add = (record: TurnRecord) => {
    const known = byId.get(record.id);

    if (!known) byId.set(record.id, record);
    else if (!known.name && record.name) byId.set(record.id, { ...known, name: record.name });
  };

  for (const call of calls) {
    if (call.state !== "completed") continue;

    const payload = toolPayload(call.output);
    const record = callRecord(call);

    if (record) {
      add(record);

      for (const related of relatedRecords(payload)) add(related);

      continue;
    }

    const list = listRows(call.name, payload);

    if (!list) continue;

    for (const row of list.rows) {
      add({ kind: list.kind, id: row.id, name: row.name.trim() });

      const company = companyOf(row);

      if (company) add(company);
    }
  }

  return [...byId.values()];
}

/** Both lists once each by id, `first` taking precedence; a name either gives fills a gap. */
export function mergeRecords(
  first: readonly TurnRecord[],
  then: readonly TurnRecord[],
): readonly TurnRecord[] {
  if (then.length === 0) return first;

  const byId = new Map(first.map((record) => [record.id, record]));

  for (const record of then) {
    const known = byId.get(record.id);

    if (!known) byId.set(record.id, record);
    else if (!known.name && record.name) byId.set(record.id, { ...known, name: record.name });
  }

  return [...byId.values()];
}

/**
 * For each turn, the records the turns before it touched, so a later reply's names for them open
 * them too ("Repeat the word Ramp" after a turn that read Ramp's contact).
 */
export function earlierRecords(turns: readonly (readonly Call[])[]): (readonly TurnRecord[])[] {
  let seen: readonly TurnRecord[] = [];

  return turns.map((calls) => {
    const before = seen;

    seen = mergeRecords(seen, turnRecords(calls));

    return before;
  });
}
