import { type MentionPart, mentionMatcher } from "../record-mentions.ts";
import type { Person, Task, Vendor } from "./rows.ts";

/**
 * Records' marks, the picture before their name in a table, a sheet, a chip or ⌘K: a person's
 * avatar (their member account's picture, or initials) and a vendor's logo (copied into our
 * storage, or initials). Every mark is read from synced rows, never fetched per record.
 */

export type RecordMark =
  | { readonly kind: "person"; readonly name: string; readonly image: string | null }
  | { readonly kind: "vendor"; readonly name: string; readonly logo: string | null };

/**
 * A person's picture: the picture of their member account when they are a member, the same
 * image `MemberAvatar` shows. A person who is not a member has none and shows initials.
 */
export function personImage(
  person: Pick<Person, "user_id">,
  memberOf: (userId: string) => { readonly image: string | null } | null,
): string | null {
  return person.user_id ? (memberOf(person.user_id)?.image ?? null) : null;
}

export const personMark = (person: Pick<Person, "name">, image: string | null): RecordMark => ({
  kind: "person",
  name: person.name,
  image,
});

export const vendorMark = (vendor: Pick<Vendor, "name" | "logo">): RecordMark => ({
  kind: "vendor",
  name: vendor.name,
  logo: vendor.logo,
});

/** A record a title names, shown as its chip: its kind and id open it, its mark leads it. */
export interface LinkedRecord {
  readonly kind: "person" | "vendor";
  readonly id: string;
  readonly name: string;
  readonly mark: RecordMark;
}

/**
 * The records a task is about that can show as chips: its person and its vendor (a hub task's
 * source record, such as "Run a background check for Ada Lovelace").
 */
export function taskLinks(
  task: Pick<Task, "person_id" | "vendor_id">,
  people: ReadonlyMap<string, Pick<Person, "id" | "name" | "user_id">>,
  vendors: ReadonlyMap<string, Pick<Vendor, "id" | "name" | "logo">>,
  imageOf: (person: Pick<Person, "user_id">) => string | null,
): readonly LinkedRecord[] {
  const person = task.person_id ? people.get(task.person_id) : undefined;
  const vendor = task.vendor_id ? vendors.get(task.vendor_id) : undefined;

  return [
    ...(person
      ? [
          {
            kind: "person" as const,
            id: person.id,
            name: person.name,
            mark: personMark(person, imageOf(person)),
          },
        ]
      : []),
    ...(vendor
      ? [{ kind: "vendor" as const, id: vendor.id, name: vendor.name, mark: vendorMark(vendor) }]
      : []),
  ];
}

/** A run of a title: plain text, or a linked record's name as the title wrote it. */
export interface TitlePart extends MentionPart {
  /** Where the run starts in the title; runs never reorder, so it keys them. */
  readonly start: number;
  readonly link: LinkedRecord | null;
  /** The match highlight inside this run, as `[start, end, …]` offsets into its `text`. */
  readonly ranges: readonly number[] | null;
}

/**
 * `title` split into plain runs and the names of `links`, each with its share of the search
 * highlight `ranges` (offsets into the whole title, as `rankSearch` gives them).
 */
export function titleParts(
  title: string,
  links: readonly LinkedRecord[],
  ranges: readonly number[] | null = null,
): readonly TitlePart[] {
  const parts =
    links.length === 0 ? [{ text: title, id: null }] : mentionMatcher(links).parts(title);

  const byId = new Map(links.map((link) => [link.id, link]));
  let offset = 0;

  return parts.map((part) => {
    const start = offset;
    const end = start + part.text.length;

    offset = end;

    return {
      text: part.text,
      id: part.id,
      start,
      link: part.id === null ? null : (byId.get(part.id) ?? null),
      ranges: ranges === null ? null : rangesWithin(ranges, start, end),
    };
  });
}

/** The highlight ranges that fall in `[start, end)`, clipped and made relative to `start`. */
function rangesWithin(ranges: readonly number[], start: number, end: number) {
  const within: number[] = [];

  for (let index = 0; index + 1 < ranges.length; index += 2) {
    const from = Math.max(ranges[index] ?? 0, start);
    const to = Math.min(ranges[index + 1] ?? 0, end);

    if (from < to) within.push(from - start, to - start);
  }

  return within;
}
