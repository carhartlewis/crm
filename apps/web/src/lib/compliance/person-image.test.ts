import { describe, expect, test } from "bun:test";
import { personImage } from "./person-image.ts";

const members = [{ id: "usr_lc", image: "https://blob.example/users/usr_lc/avatar" }];

const memberOf = (id: string | null) => members.find((member) => member.id === id) ?? null;

describe("a person's picture", () => {
  test("is their member account's picture", () => {
    expect(personImage({ user_id: "usr_lc" }, memberOf)).toBe(
      "https://blob.example/users/usr_lc/avatar",
    );
  });

  test("is none for a person who is not a member, or whose member has no picture", () => {
    expect(personImage({ user_id: null }, memberOf)).toBeNull();
    expect(personImage({ user_id: "usr_gone" }, memberOf)).toBeNull();
    expect(personImage({ user_id: "usr_lc" }, () => ({ image: null }))).toBeNull();
  });
});
