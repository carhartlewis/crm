import { describe, expect, test } from "bun:test";
import { type LinkedRecord, personImage, taskLinks, titleParts } from "./marks.ts";

const members = new Map([
  ["usr_lewis", { image: "https://storage.test/users/usr_lewis/avatar" }],
  ["usr_bo", { image: null }],
]);

const memberOf = (userId: string) => members.get(userId) ?? null;
const imageOf = (person: { user_id: string | null }) => personImage(person, memberOf);

describe("personImage", () => {
  test("a person who is a member shows their member account's picture", () => {
    expect(imageOf({ user_id: "usr_lewis" })).toBe("https://storage.test/users/usr_lewis/avatar");
  });

  test("a member without a picture, a former member and a person who isn't one show initials", () => {
    expect(imageOf({ user_id: "usr_bo" })).toBeNull();
    expect(imageOf({ user_id: "usr_gone" })).toBeNull();
    expect(imageOf({ user_id: null })).toBeNull();
  });
});

const lewis = { id: "psn_lewis", name: "Lewis Carhart", user_id: "usr_lewis" };
const slack = { id: "vnd_slack", name: "Slack", logo: "https://storage.test/logos/slack.com" };
const people = new Map([[lewis.id, lewis]]);
const vendors = new Map([[slack.id, slack]]);

describe("taskLinks", () => {
  test("a task about a person links them with their avatar", () => {
    expect(taskLinks({ person_id: lewis.id, vendor_id: null }, people, vendors, imageOf)).toEqual([
      {
        kind: "person",
        id: lewis.id,
        name: "Lewis Carhart",
        mark: {
          kind: "person",
          name: "Lewis Carhart",
          image: "https://storage.test/users/usr_lewis/avatar",
        },
      },
    ]);
  });

  test("a task about a vendor links it with its logo", () => {
    expect(taskLinks({ person_id: null, vendor_id: slack.id }, people, vendors, imageOf)).toEqual([
      {
        kind: "vendor",
        id: slack.id,
        name: "Slack",
        mark: { kind: "vendor", name: "Slack", logo: "https://storage.test/logos/slack.com" },
      },
    ]);
  });

  test("a task about nothing, or about a record not synced yet, links nothing", () => {
    expect(taskLinks({ person_id: null, vendor_id: null }, people, vendors, imageOf)).toEqual([]);
    expect(taskLinks({ person_id: "psn_new", vendor_id: null }, people, vendors, imageOf)).toEqual(
      [],
    );
  });
});

describe("titleParts", () => {
  const links: readonly LinkedRecord[] = taskLinks(
    { person_id: lewis.id, vendor_id: null },
    people,
    vendors,
    imageOf,
  );

  test("the linked record's name becomes its own part, the rest stays text", () => {
    const parts = titleParts("Run a background check for Lewis Carhart", links);

    expect(parts.map((part) => [part.text, part.start, part.link?.id ?? null])).toEqual([
      ["Run a background check for ", 0, null],
      ["Lewis Carhart", 27, "psn_lewis"],
    ]);
  });

  test("a name in the middle of a title splits it in three", () => {
    const parts = titleParts("Have Lewis Carhart complete security awareness training", links);

    expect(parts.map((part) => part.text)).toEqual([
      "Have ",
      "Lewis Carhart",
      " complete security awareness training",
    ]);
  });

  test("each part keeps its share of the search highlight, relative to its own text", () => {
    // "lewis" matched at 5–10 of "Have Lewis Carhart…", and "have" at 0–4.
    const parts = titleParts("Have Lewis Carhart complete it", links, [0, 4, 5, 10]);

    expect(parts.map((part) => part.ranges)).toEqual([[0, 4], [0, 5], []]);
  });

  test("a highlight across a boundary is split between the parts", () => {
    const parts = titleParts("Have Lewis Carhart complete it", links, [3, 7]);

    expect(parts.map((part) => part.ranges)).toEqual([[3, 5], [0, 2], []]);
  });

  test("a title that doesn't name the record, or with no links, is one plain part", () => {
    expect(titleParts("Review access", links)).toEqual([
      { text: "Review access", id: null, start: 0, link: null, ranges: null },
    ]);

    expect(titleParts("Lewis Carhart", [])).toEqual([
      { text: "Lewis Carhart", id: null, start: 0, link: null, ranges: null },
    ]);
  });
});
