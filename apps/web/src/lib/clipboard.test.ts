import { expect, test } from "bun:test";
import { type ClipboardWriter, copyLinks, copyText } from "./clipboard.ts";

function recording() {
  const written: string[] = [];

  const clipboard: ClipboardWriter = {
    writeText: async (text) => {
      written.push(text);
    },
  };

  return { written, clipboard };
}

const refusing: ClipboardWriter = {
  writeText: () => Promise.reject(new Error("Document is not focused.")),
};

test("a copy writes the text and says it landed", async () => {
  const { written, clipboard } = recording();

  expect(await copyText("Evidence for CC6.1", undefined, clipboard)).toBe(true);
  expect(written).toEqual(["Evidence for CC6.1"]);
});

test("a refused copy reports failure instead of throwing", async () => {
  expect(await copyText("anything", undefined, refusing)).toBe(false);
  expect(await copyLinks(["https://example.test/chats/a"], { clipboard: refusing })).toBe(false);
});

test("several links copy as one block, one per line", async () => {
  const { written, clipboard } = recording();

  expect(
    await copyLinks(["https://example.test/chats/a", "https://example.test/chats/b"], {
      clipboard,
    }),
  ).toBe(true);

  expect(written).toEqual(["https://example.test/chats/a\nhttps://example.test/chats/b"]);
});

test("links copy at once, but count as copied only once they open", async () => {
  const { written, clipboard } = recording();
  const sharing = Promise.withResolvers<boolean>();
  const opens = sharing.promise;

  const copy = copyLinks(["https://example.test/chats/a"], { clipboard, opens });

  // Written before sharing settles: a browser may refuse a copy made after a wait.
  expect(written).toEqual(["https://example.test/chats/a"]);

  sharing.resolve(false);

  // The chat couldn't be shared: the link won't open, so the copy failed.
  expect(await copy).toBe(false);
  expect(
    await copyLinks(["https://example.test/chats/a"], { clipboard, opens: Promise.resolve(true) }),
  ).toBe(true);
});
