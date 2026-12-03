/** An emoji and the shortcodes it goes by (`dog`, `dog2`), as GitHub and Slack name them. */
export interface Emoji {
  readonly glyph: string;
  readonly names: readonly string[];
}

/** A `:name` being typed: where it sits in the text and what it searches for. */
export interface EmojiQuery {
  /** The index of the colon. */
  readonly start: number;
  /** The caret: the end of what is typed. */
  readonly end: number;
  readonly query: string;
}

/** One row of the picker: the glyph, the name that matched, and where the query sits in it. */
export interface EmojiMatch {
  readonly glyph: string;
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/** The picker opens from this many letters after the colon, so `:)` and `:D` stay text. */
const MIN_QUERY_LENGTH = 2;

const MAX_MATCHES = 8;

/**
 * The `:name` that ends at the caret, or null. The colon must start a word (the text's start,
 * a space or an opening bracket or quote), so times (`10:30`) and URLs (`https://`) don't open it.
 */
export function emojiQuery(text: string, caret: number): EmojiQuery | null {
  const match = /(?:^|[\s([{"'])(:([a-z0-9_+-]+))$/i.exec(text.slice(0, caret));
  const typed = match?.[1];
  const query = match?.[2];

  if (!typed || !query || query.length < MIN_QUERY_LENGTH) return null;

  return { start: caret - typed.length, end: caret, query: query.toLowerCase() };
}

/** How a name matches: exact, prefix, a word in it (`guide_dog`), anywhere (`hotdog`); -1 for none. */
function tier(name: string, query: string) {
  if (name === query) return 0;

  if (name.startsWith(query)) return 1;

  if (name.includes(`_${query}`)) return 2;

  return name.includes(query) ? 3 : -1;
}

/**
 * The emoji for a query: exact names, then prefixes, then words, then anywhere, shorter names
 * first. One row per glyph, under its best name.
 */
export function matchEmoji(
  query: string,
  catalog: readonly Emoji[],
  limit = MAX_MATCHES,
): readonly EmojiMatch[] {
  interface Ranked {
    readonly match: EmojiMatch;
    readonly tier: number;
    readonly order: number;
  }

  const byRank = (a: Ranked, b: Ranked) =>
    a.tier - b.tier || a.match.name.length - b.match.name.length || a.order - b.order;

  const ranked = catalog.flatMap((emoji, order) => {
    const named = emoji.names.flatMap((name): Ranked[] => {
      const rank = tier(name, query);

      if (rank === -1) return [];

      const from: number = rank === 2 ? name.indexOf(`_${query}`) + 1 : name.indexOf(query);

      return [
        { match: { glyph: emoji.glyph, name, from, to: from + query.length }, tier: rank, order },
      ];
    });

    return named.toSorted(byRank).slice(0, 1);
  });

  return ranked
    .toSorted(byRank)
    .slice(0, limit)
    .map(({ match }) => match);
}

/** What replaces the `:name`: the glyph, and a space unless one already follows. */
export function emojiInsertion(text: string, query: EmojiQuery, glyph: string) {
  return /^\s/.test(text.slice(query.end)) ? glyph : `${glyph} `;
}

export function sameEmojiQuery(a: EmojiQuery | null, b: EmojiQuery | null) {
  return a?.start === b?.start && a?.end === b?.end && a?.query === b?.query;
}

let catalog: readonly Emoji[] | null = null;
let loading: Promise<readonly Emoji[]> | null = null;

/** The catalog, if it has loaded. */
export function loadedEmoji() {
  return catalog;
}

/** Loads the catalog once, in its own chunk: the composer starts it on the first colon. */
export function loadEmoji(): Promise<readonly Emoji[]> {
  if (loading) return loading;

  loading = import("gemoji").then(({ gemoji }) => {
    catalog = gemoji.map((emoji) => ({ glyph: emoji.emoji, names: emoji.names }));

    return catalog;
  });

  // A failed chunk load tries again on the next colon.
  loading.catch(() => {
    loading = null;
  });

  return loading;
}
