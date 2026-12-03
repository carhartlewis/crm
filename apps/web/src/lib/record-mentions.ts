/**
 * Finds the workspace's records (companies, contacts) named in a field's text, so each name can
 * show as its chip. A name matches whole (never inside a longer word, a domain or an email), in
 * any case except that a capitalised name needs a capital first letter: "Ramp" is named in "RAMP
 * signed" but not in "ramp up". Names under three letters and names two records share never match.
 */

export interface MentionableRecord {
  readonly id: string;
  readonly name: string;
  readonly archived_at?: string | null;
}

/** A run of the text: plain (`id` null), or a record's name as the text wrote it. */
export interface MentionPart {
  readonly text: string;
  readonly id: string | null;
}

export interface MentionMatcher {
  /** `text` split into plain runs and record names; `skip` is a record never to match. */
  readonly parts: (text: string, skip?: string) => readonly MentionPart[];
}

interface Entry {
  readonly id: string;
  readonly name: string;
  readonly key: string;
}

const MIN_LENGTH = 3;
const WORD = /[\p{L}\p{N}_]/u;

/** Characters that join a name to a domain or an email ("ramp.com", "ops@ramp.com"). */
const JOINER = /[.@/]/;

const isWord = (char: string | undefined) => char !== undefined && WORD.test(char);

const isCapital = (char: string) => char !== char.toLowerCase() && char === char.toUpperCase();

const prefix = (text: string) => text.slice(0, MIN_LENGTH).toLowerCase();

function startsName(text: string, at: number) {
  const before = text[at - 1];

  return !isWord(before) && !(before !== undefined && JOINER.test(before));
}

function endsName(text: string, end: number) {
  const after = text[end];

  if (isWord(after)) return false;

  return !(after !== undefined && JOINER.test(after) && isWord(text[end + 1]));
}

const NO_PARTS: readonly MentionPart[] = [];

export function mentionMatcher(records: readonly MentionableRecord[]): MentionMatcher {
  const byKey = new Map<string, Entry | null>();

  for (const record of records) {
    const name = record.name.trim();

    if (record.archived_at || name.length < MIN_LENGTH || name.includes("\n")) continue;

    const key = name.toLowerCase();

    byKey.set(key, byKey.has(key) ? null : { id: record.id, name, key });
  }

  // Longest first, so "Mercury Bank" wins over "Mercury" where both are named.
  const index = new Map<string, Entry[]>();

  for (const entry of byKey.values()) {
    if (!entry) continue;

    const bucket = index.get(prefix(entry.name)) ?? [];

    bucket.push(entry);
    index.set(prefix(entry.name), bucket);
  }

  for (const bucket of index.values()) bucket.sort((a, b) => b.name.length - a.name.length);

  const matchAt = (text: string, at: number, skip: string | undefined) => {
    const bucket = index.get(prefix(text.slice(at, at + MIN_LENGTH)));

    if (!bucket || !startsName(text, at)) return null;

    return (
      bucket.find(
        (entry) =>
          entry.id !== skip &&
          text.slice(at, at + entry.name.length).toLowerCase() === entry.key &&
          (!isCapital(entry.name[0] ?? "") || isCapital(text[at] ?? "")) &&
          endsName(text, at + entry.name.length),
      ) ?? null
    );
  };

  return {
    parts: (text, skip) => {
      if (!text) return NO_PARTS;

      if (index.size === 0) return [{ text, id: null }];

      const parts: MentionPart[] = [];
      let plain = 0;
      let at = 0;

      while (at < text.length) {
        const entry = matchAt(text, at, skip);

        if (!entry) {
          at += 1;
          continue;
        }

        if (at > plain) parts.push({ text: text.slice(plain, at), id: null });

        parts.push({ text: text.slice(at, at + entry.name.length), id: entry.id });
        at += entry.name.length;
        plain = at;
      }

      if (plain < text.length) parts.push({ text: text.slice(plain), id: null });

      return parts;
    },
  };
}
