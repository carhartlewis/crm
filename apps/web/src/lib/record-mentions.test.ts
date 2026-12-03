import { describe, expect, test } from "bun:test";
import { mentionMatcher } from "./record-mentions.ts";

const matcher = mentionMatcher([
  { id: "com_r", name: "Ramp" },
  { id: "com_m", name: "Mercury" },
  { id: "com_mb", name: "Mercury Bank" },
  { id: "com_x", name: "xAI" },
  { id: "com_old", name: "Brex", archived_at: "2026-01-01T00:00:00Z" },
  { id: "com_hp", name: "HP" },
  { id: "com_a1", name: "Acme" },
  { id: "com_a2", name: "acme" },
  { id: "ctc_d", name: "Daniel Kang" },
  { id: "ctc_j", name: "Jordan Lee" },
  { id: "com_j", name: "Jordan Lee" },
]);

const plain = (text: string) => ({ text, id: null });

describe("mentionMatcher", () => {
  test("every name in the text becomes a mention, keeping the text around it", () => {
    expect(matcher.parts("Left Ramp for Mercury, then back to Ramp's ops team.")).toEqual([
      plain("Left "),
      { text: "Ramp", id: "com_r" },
      plain(" for "),
      { text: "Mercury", id: "com_m" },
      plain(", then back to "),
      { text: "Ramp", id: "com_r" },
      plain("'s ops team."),
    ]);
  });

  test("the longest name wins", () => {
    expect(matcher.parts("Banks with Mercury Bank.")).toEqual([
      plain("Banks with "),
      { text: "Mercury Bank", id: "com_mb" },
      plain("."),
    ]);
  });

  test("a capitalised name needs a capital, but any case after it", () => {
    expect(matcher.parts("we ramp up")).toEqual([plain("we ramp up")]);
    expect(matcher.parts("RAMP signed")).toEqual([{ text: "RAMP", id: "com_r" }, plain(" signed")]);
    expect(matcher.parts("XAI and xai")).toEqual([
      { text: "XAI", id: "com_x" },
      plain(" and "),
      { text: "xai", id: "com_x" },
    ]);
  });

  test("names inside words, domains and emails stay text", () => {
    for (const text of ["Rampant growth", "See Ramp.com", "ops@Ramp", "mercury.com/Ramp"]) {
      expect(matcher.parts(text)).toEqual([plain(text)]);
    }
  });

  test("archived, short, shared and skipped names never match", () => {
    expect(matcher.parts("Brex, HP and Acme")).toEqual([plain("Brex, HP and Acme")]);
    expect(matcher.parts("Ramp and Mercury", "com_r")).toEqual([
      plain("Ramp and "),
      { text: "Mercury", id: "com_m" },
    ]);
  });

  test("a person's full name becomes a mention beside a company's", () => {
    expect(matcher.parts("Daniel Kang moved to Ramp.")).toEqual([
      { text: "Daniel Kang", id: "ctc_d" },
      plain(" moved to "),
      { text: "Ramp", id: "com_r" },
      plain("."),
    ]);
    expect(matcher.parts("Daniel joined")).toEqual([plain("Daniel joined")]);
  });

  test("a name a contact and a company share never matches", () => {
    expect(matcher.parts("Jordan Lee")).toEqual([plain("Jordan Lee")]);
  });

  test("empty text has no parts", () => {
    expect(matcher.parts("")).toEqual([]);
  });
});
