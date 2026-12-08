import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ApiError, isNotFound, request } from "./api-fetch.ts";

const answering = (status: number, body: Readonly<Record<string, string>>) =>
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json(body, { status }));

afterEach(() => mock.restore());

/** What a call threw, or null when it answered. */
const refusal = (path: string) =>
  request(path).then(
    () => null,
    (caught: Error) => caught,
  );

describe("API calls", () => {
  test("a refusal keeps the API's message and its status", async () => {
    answering(404, { _tag: "NotFound", message: "Chat not found" });

    const error = await refusal("/api/chats/cht_1");

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: "Chat not found", status: 404 });
    expect(isNotFound(error)).toBe(true);
  });

  test("only a 404 counts as not found", async () => {
    answering(500, {});

    const error = await refusal("/api/chats/cht_1");

    expect(error).toMatchObject({ message: "Something went wrong. Try again.", status: 500 });
    expect(isNotFound(error)).toBe(false);
    expect(isNotFound(new Error("Chat not found"))).toBe(false);
  });

  test("a success answers its JSON", async () => {
    answering(200, { id: "cht_1" });

    expect(await request<{ id: string }>("/api/chats/cht_1")).toEqual({ id: "cht_1" });
  });
});
