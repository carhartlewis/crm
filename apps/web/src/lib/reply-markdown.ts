/**
 * Tidies an agent reply before it renders, so a slip in the agent's formatting doesn't show:
 * a bulleted "Company — text" list becomes a table, a table that repeats companies already
 * shown as records goes, and a table's first-column company names become record links, so
 * every such row opens its company. The first time the reply names a record this turn's tool
 * calls touched, the name becomes its mention. A record mention the agent wrapped in backticks, or wrote
 * after the same name in bold, becomes a bare mention so it renders as its chip.
 */

export interface NamedRecord {
  readonly id: string;
  readonly name: string;
}

/**
 * The workspace's records a chat names as chips, by the directive their mention uses
 * (`:vendor[Slack]{record="ven_…"}`). A pentest finding is `finding`; evidence opens its control.
 */
export const RECORD_MENTIONS = [
  "task",
  "person",
  "policy",
  "vendor",
  "risk",
  "framework",
  "control",
  "evidence",
  "finding",
  "device",
] as const;

export type RecordMention = (typeof RECORD_MENTIONS)[number];

/**
 * A record the chat may name: one this turn's tool calls touched (`turnRecords`), the workspace,
 * or one of the workspace's synced records, so the text's name for it can open it.
 */
export interface MentionableRecord {
  readonly kind: "company" | "contact" | "deal" | "workspace" | RecordMention;
  readonly id: string;
  readonly name: string | undefined;
  /** What the text shows for any of its names, if anything (an evidence item's name for its code). */
  readonly label?: string | undefined;
}

const CRM_KINDS = new Set<MentionableRecord["kind"]>(["company", "contact", "deal", "workspace"]);

const RECORDS_FENCE = /```island-records\s*\n([\s\S]*?)\n```/g;
const IDS = /"ids"\s*:\s*\[([^\]]*)\]/;
const MENTION = /^:company\[([^\]]*)\]\{[^}]*\}$/;

const key = (name: string) => name.trim().toLowerCase();

/** The plain text of a table cell: no emphasis, no record mention, no padding. */
function cellName(cell: string) {
  const text = cell.trim().replaceAll(/\*\*|__/g, "");

  return MENTION.exec(text)?.[1] ?? text;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

const isTableLine = (line: string) => line.trim().startsWith("|");
const isSeparator = (line: string) => /^\|?\s*:?-{3,}/.test(line.trim());

/** The ids listed in the reply's `island-records` blocks. */
function shownIds(text: string) {
  const ids = new Set<string>();

  for (const match of text.matchAll(RECORDS_FENCE)) {
    const list = IDS.exec(match[1] ?? "")?.[1] ?? "";

    for (const id of list.matchAll(/"([^"]+)"/g)) if (id[1]) ids.add(id[1]);
  }

  return ids;
}

const LIST_ITEM = /^\s*[-*•]\s+(.+?)\s+[—–-]\s+(.+)$/;

/**
 * Runs of bullets where every item is "Company — text" for a known company become a
 * "Company | Summary" table (the agent is told to write tables; this catches the slips).
 */
function listsToTables(lines: readonly string[], byName: ReadonlyMap<string, NamedRecord>) {
  const out: string[] = [];
  let index = 0;

  while (index < lines.length) {
    let end = index;
    const rows: { company: NamedRecord; summary: string }[] = [];

    while (end < lines.length) {
      const match = LIST_ITEM.exec(lines[end] ?? "");
      const company = match ? byName.get(key(cellName(match[1] ?? ""))) : undefined;

      if (!match || !company) break;

      rows.push({ company, summary: (match[2] ?? "").replaceAll("|", "\\|") });
      end += 1;
    }

    // A list that only starts like this (one item, or more bullets after) stays a list.
    const next = lines[end] ?? "";

    if (rows.length >= 2 && !/^\s*[-*•]\s/.test(next)) {
      out.push("| Company | Summary |", "| --- | --- |");

      for (const row of rows) {
        out.push(`| :company[${row.company.name}]{record="${row.company.id}"} | ${row.summary} |`);
      }

      index = end;
      continue;
    }

    out.push(lines[index] ?? "");
    index += 1;
  }

  return out;
}

const QUOTED_MENTION = /`(:(?:company|contact|deal|workspace)\[[^\]`\n]*\]\{record="[^"`\n]*"\})`/g;

const NAMED_MENTION =
  /(\*\*|__)([^*_\n]+)\1\s*\(\s*(:(?:company|contact|deal|workspace)\[([^\]\n]*)\]\{record="[^"\n]*"\})\s*\)/g;

/**
 * Mentions as the agent should have written them: never inside inline code (where they show as
 * source), and never after the same name in bold ("**Mercury** (:company[Mercury]{…})").
 */
function bareMentions(line: string) {
  return line
    .replaceAll(QUOTED_MENTION, "$1")
    .replaceAll(NAMED_MENTION, (whole, _mark, name: string, mention: string, label: string) =>
      key(name) === key(label) ? mention : whole,
    );
}

/** Applies `change` to every line outside code fences. */
function proseLines(lines: readonly string[], change: (line: string) => string) {
  let fenced = false;

  return lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;

      return line;
    }

    return fenced ? line : change(line);
  });
}

/** Text a name must never be linked inside: inline code, a mention, a link, a heading. */
const PROTECTED =
  /https?:\/\/[^\s<>]+|`[^`\n]*`|:[a-z]+\[[^\]\n]*\]\{[^}\n]*\}|!?\[[^\]\n]*\]\([^)\n]*\)|^\s*#.*$/g;

const NO_RECORDS: readonly MentionableRecord[] = [];

const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A record's name alone, bold or not, never inside a longer word, an id (`IAC-08` in
 * `E-IAC-08` or `IAC-08.1`), a domain or an email (`slack.com`, `ops@slack.com`).
 */
function namePattern(name: string, kind: MentionableRecord["kind"]) {
  const exact = escapeRegExp(name);
  const split = name.indexOf(" ");

  // A reply may introduce a contact as "Max (Maximilian) Tagher".
  const alias =
    kind === "contact" && split > 0
      ? `|[\\p{L}\\p{M}'’-]+ \\(${escapeRegExp(name.slice(0, split))}\\)${escapeRegExp(name.slice(split))}`
      : "";

  return new RegExp(
    `(?<![\\p{L}\\p{N}_.@/-])(\\*\\*|__)?(${exact}${alias})\\1(?![\\p{L}\\p{N}_]|[-.@/][\\p{L}\\p{N}])`,
    "giu",
  );
}

const isCapital = (char: string) => char !== char.toLowerCase() && char === char.toUpperCase();

/**
 * Whether the text's words name the record: a workspace or CRM name in any case; a synced
 * record's capitalised name only with its capital ("Slack", not "slack off").
 */
function namesRecord(record: MentionableRecord & { readonly name: string }, written: string) {
  const first = record.name[0] ?? "";

  return CRM_KINDS.has(record.kind) || !isCapital(first) || written[0] === first;
}

/**
 * Replaces the first match of `pattern` (global) in `line` outside protected spans that `accept`
 * takes, or returns null when there is none.
 */
function replaceOutside(
  line: string,
  pattern: RegExp,
  replacement: (label: string) => string,
  accept: (label: string) => boolean,
) {
  let start = 0;

  for (const span of [...line.matchAll(PROTECTED), null]) {
    const end = span ? (span.index ?? 0) : line.length;

    const match = line
      .slice(start, end)
      .matchAll(pattern)
      .find((found) => accept(found[2] ?? found[0]));

    if (match) {
      const at = start + match.index;

      return `${line.slice(0, at)}${replacement(match[2] ?? match[0])}${line.slice(at + match[0].length)}`;
    }

    if (span) start = end + span[0].length;
  }

  return null;
}

/**
 * Replaces every match of `pattern` (global) in `line` outside protected spans that `accept` takes.
 */
function replaceAllOutside(
  line: string,
  pattern: RegExp,
  replacement: string,
  accept: (label: string) => boolean,
) {
  let out = "";
  let start = 0;

  for (const span of [...line.matchAll(PROTECTED), null]) {
    const end = span ? (span.index ?? 0) : line.length;

    out += line
      .slice(start, end)
      .replaceAll(pattern, (whole, _mark, label: string) => (accept(label) ? replacement : whole));

    if (span) out += span[0];
    start = end + (span?.[0].length ?? 0);
  }

  return out;
}

/**
 * The first time the text names a record, the name becomes its mention, so it shows as a chip
 * that opens it. Longer names go first ("Mercury — New opportunity" before "Mercury", "E-IAC-08
 * (User list)" before "E-IAC-08"); a record gets one chip however many names it has. A record
 * with a label shows it in its chip and in place of its later names, so an evidence code never
 * shows. A record already mentioned, a name of under three letters, and a name two records share
 * stay as they are.
 */
function linkNames(lines: readonly string[], records: readonly MentionableRecord[]) {
  const text = lines.join("\n");
  const prose = text.toLowerCase();
  const owners = new Map<string, string | null>();

  const named = records.flatMap((record) => {
    const name = record.name?.trim();

    if (
      !name ||
      (record.kind !== "workspace" && name.length < 3) ||
      /[[\]\n|]/.test(name) ||
      // A quick check before the pattern: every word of the name is in the text.
      !key(name)
        .split(/\s+/)
        .every((word) => prose.includes(word)) ||
      text.includes(record.id)
    )
      return [];

    const owner = owners.get(key(name));

    owners.set(key(name), owner === undefined || owner === record.id ? record.id : null);

    return [{ ...record, name }];
  });

  const linked = new Set<string>();
  let out = [...lines];

  for (const record of named.toSorted((a, b) => b.name.length - a.name.length)) {
    const { label } = record;

    if (owners.get(key(record.name)) !== record.id || (linked.has(record.id) && !label)) continue;

    const pattern = namePattern(record.name, record.kind);

    const mention = (written: string) =>
      `:${record.kind}[${label ?? written}]{record="${record.id}"}`;

    const accept = (written: string) => namesRecord(record, written);

    const relabel = (line: string) =>
      label ? replaceAllOutside(line, pattern, label, accept) : line;

    out = proseLines(out, (line) => {
      if (linked.has(record.id)) return relabel(line);

      const changed = replaceOutside(line, pattern, mention, accept);

      if (changed === null) return line;

      linked.add(record.id);

      // The chip is a protected span, so only the names after it change.
      return relabel(changed);
    });
  }

  return out;
}

const NO_RECORDS_YET: readonly MentionableRecord[] = [];

/**
 * Resolve names in a member's message against the workspace, its synced companies and its
 * synced records (`records`).
 */
export function memberMarkdown(
  text: string,
  companies: readonly NamedRecord[],
  workspace?: NamedRecord,
  records: readonly MentionableRecord[] = NO_RECORDS_YET,
) {
  const prose = text.toLowerCase();
  const matches = new Map<string, NamedRecord | null>();

  for (const company of companies) {
    const name = key(company.name);

    if (name && prose.includes(name) && name !== (workspace && key(workspace.name))) {
      matches.set(name, matches.has(name) ? null : company);
    }
  }

  const mentioned: MentionableRecord[] = workspace ? [{ ...workspace, kind: "workspace" }] : [];

  for (const company of matches.values()) {
    if (company) mentioned.push({ ...company, kind: "company" });
  }

  return linkNames(text.split("\n"), [...mentioned, ...records]).join("\n");
}

/**
 * `touched` are the records this turn's calls touched; `records` the workspace's synced records,
 * whose names in the reply become their chips too.
 */
export function tidyReply(
  text: string,
  companies: readonly NamedRecord[],
  touched: readonly MentionableRecord[] = NO_RECORDS,
  workspace?: NamedRecord,
  records: readonly MentionableRecord[] = NO_RECORDS,
) {
  const byName = new Map(companies.map((company) => [key(company.name), company]));
  const shown = shownIds(text);

  const shownNames = new Set(
    companies.flatMap((company) => (shown.has(company.id) ? [key(company.name)] : [])),
  );

  const lines = linkNames(listsToTables(proseLines(text.split("\n"), bareMentions), byName), [
    ...touched,
    ...(workspace ? [{ ...workspace, kind: "workspace" as const }] : []),
    ...records,
  ]);

  const out: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    // A table: a header row, a separator row, then body rows.
    if (!isTableLine(line) || !isSeparator(lines[index + 1] ?? "")) {
      out.push(line);
      index += 1;
      continue;
    }

    let end = index + 2;

    while (end < lines.length && isTableLine(lines[end] ?? "")) end += 1;

    const body = lines.slice(index + 2, end);
    const names = body.map((row) => key(cellName(cells(row)[0] ?? "")));
    const repeats = names.length > 0 && names.every((name) => shownNames.has(name));

    if (!repeats) {
      out.push(line, lines[index + 1] ?? "");

      for (const row of body) {
        const [first = "", ...rest] = cells(row);
        const company = MENTION.test(first.trim()) ? undefined : byName.get(key(cellName(first)));

        out.push(
          company
            ? `| :company[${company.name}]{record="${company.id}"} | ${rest.join(" | ")} |`
            : row,
        );
      }
    }

    index = end;
  }

  return out.join("\n");
}
