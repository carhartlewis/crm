import { describe, expect, test } from "bun:test";
import { type Bucket, copyBucket } from "./rename-storage.ts";

/** A bucket in memory, listed one object per page. */
function memoryBucket(objects: Record<string, { body: string; type: string }>) {
  const store = new Map(
    Object.entries(objects).map(([key, object]) => [
      key,
      { body: new TextEncoder().encode(object.body).slice().buffer, type: object.type },
    ]),
  );

  const bucket: Bucket = {
    list: async (token) => {
      const keys = [...store.keys()].toSorted();
      const index = token ? Number(token) : 0;
      const key = keys[index];

      return {
        objects: key ? [{ key, size: store.get(key)?.body.byteLength ?? 0 }] : [],
        next: index + 1 < keys.length ? String(index + 1) : undefined,
      };
    },
    size: async (key) => store.get(key)?.body.byteLength ?? null,
    read: async (key) => {
      const object = store.get(key);

      if (!object) throw new Error(`missing ${key}`);

      return object;
    },
    write: async (key, body, type) => {
      store.set(key, { body, type });
    },
  };

  const text = () =>
    Object.fromEntries(
      [...store].map(([key, object]) => [
        key,
        { body: new TextDecoder().decode(object.body), type: object.type },
      ]),
    );

  return { bucket, text };
}

describe("rename:storage", () => {
  test("copies every object with its type, and a second run copies nothing", async () => {
    const from = memoryBucket({
      "public/users/u1/avatar": { body: "png", type: "image/png" },
      "public/favicons/acme.com": { body: "ico!", type: "image/x-icon" },
      "chat-files/cht_1/a.pdf": { body: "pdf", type: "application/pdf" },
    });

    const to = memoryBucket({});

    expect(await copyBucket(from.bucket, to.bucket)).toEqual({ copied: 3, skipped: 0 });
    expect(to.text()).toEqual(from.text());
    expect(await copyBucket(from.bucket, to.bucket)).toEqual({ copied: 0, skipped: 3 });
  });

  test("copies again an object the target holds at another size", async () => {
    const from = memoryBucket({ "public/users/u1/avatar": { body: "new png", type: "image/png" } });
    const to = memoryBucket({ "public/users/u1/avatar": { body: "png", type: "image/png" } });

    expect(await copyBucket(from.bucket, to.bucket)).toEqual({ copied: 1, skipped: 0 });
    expect(to.text()["public/users/u1/avatar"]?.body).toBe("new png");
  });
});
