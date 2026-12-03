import { describe, expect, test } from "bun:test";
import {
  type Emoji,
  emojiInsertion,
  emojiQuery,
  loadEmoji,
  matchEmoji,
  sameEmojiQuery,
} from "./emoji.ts";

const catalog: readonly Emoji[] = [
  { glyph: "🌭", names: ["hotdog"] },
  { glyph: "🐕‍🦺", names: ["service_dog"] },
  { glyph: "🦮", names: ["guide_dog"] },
  { glyph: "🐕", names: ["dog2"] },
  { glyph: "🐶", names: ["dog"] },
  { glyph: "👍", names: ["+1", "thumbsup"] },
  { glyph: "🐱", names: ["cat"] },
];

const names = (query: string) => matchEmoji(query, catalog).map((match) => match.name);

describe("emoji query", () => {
  test("opens after two letters at a word boundary", () => {
    expect(emojiQuery(":d", 2)).toBeNull();
    expect(emojiQuery(":do", 3)).toEqual({ start: 0, end: 3, query: "do" });
    expect(emojiQuery("good :Dog", 9)).toEqual({ start: 5, end: 9, query: "dog" });
    expect(emojiQuery("(:dog", 5)).toEqual({ start: 1, end: 5, query: "dog" });
  });

  test("stays closed inside words, times, URLs and closed shortcodes", () => {
    expect(emojiQuery("note:dog", 8)).toBeNull();
    expect(emojiQuery("10:30", 5)).toBeNull();
    expect(emojiQuery("https://acme.com", 16)).toBeNull();
    expect(emojiQuery(":dog:", 5)).toBeNull();
    expect(emojiQuery(":dog bark", 9)).toBeNull();
  });

  test("reads only what comes before the caret", () => {
    expect(emojiQuery(":dog and more", 4)).toEqual({ start: 0, end: 4, query: "dog" });
  });
});

describe("emoji matches", () => {
  test("rank exact, prefix, word, then substring", () => {
    expect(names("dog")).toEqual(["dog", "dog2", "guide_dog", "service_dog", "hotdog"]);
  });

  test("one row per glyph, under its best name", () => {
    expect(matchEmoji("thumbs", catalog)).toEqual([
      { glyph: "👍", name: "thumbsup", from: 0, to: 6 },
    ]);
    expect(names("+1")).toEqual(["+1"]);
  });

  test("marks where the query sits in the name", () => {
    const [, , guide, , hot] = matchEmoji("dog", catalog);

    expect(guide).toMatchObject({ name: "guide_dog", from: 6, to: 9 });
    expect(hot).toMatchObject({ name: "hotdog", from: 3, to: 6 });
  });

  test("stops at the limit", () => {
    expect(matchEmoji("dog", catalog, 2)).toHaveLength(2);
  });
});

describe("inserting an emoji", () => {
  test("swaps the shortcode for the glyph and a space", () => {
    expect(emojiInsertion("good :dog", { start: 5, end: 9, query: "dog" }, "🐶")).toBe("🐶 ");
  });

  test("adds no second space before one already there", () => {
    expect(emojiInsertion(":dog walk", { start: 0, end: 4, query: "dog" }, "🐶")).toBe("🐶");
  });
});

test("queries compare by place and text", () => {
  const query = { start: 0, end: 4, query: "dog" };

  expect(sameEmojiQuery(query, { ...query })).toBe(true);
  expect(sameEmojiQuery(query, { ...query, end: 3, query: "do" })).toBe(false);
  expect(sameEmojiQuery(null, null)).toBe(true);
  expect(sameEmojiQuery(query, null)).toBe(false);
});

test("the catalog holds GitHub's shortcodes", async () => {
  const loaded = await loadEmoji();

  expect(matchEmoji("dog", loaded).slice(0, 5)).toEqual([
    { glyph: "🐶", name: "dog", from: 0, to: 3 },
    { glyph: "🐕", name: "dog2", from: 0, to: 3 },
    { glyph: "🦮", name: "guide_dog", from: 6, to: 9 },
    { glyph: "🐕‍🦺", name: "service_dog", from: 8, to: 11 },
    { glyph: "🌭", name: "hotdog", from: 3, to: 6 },
  ]);
});
