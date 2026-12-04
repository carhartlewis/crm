import { describe, expect, test } from "bun:test";
import type { StoredEnrolment } from "../shared/types.ts";
import { createStore, type SecretBox, type StoreFiles } from "./store.ts";

function memoryFiles() {
  const data = new Map<string, Buffer>();

  const files: StoreFiles = {
    read: async (path) => data.get(path) ?? null,
    write: async (path, value) => {
      data.set(path, Buffer.from(value));
    },
    remove: async (path) => {
      data.delete(path);
    },
  };

  return { files, data };
}

/** A keystore that reverses the text, so the stored bytes are never the token. */
const box = (available = true): SecretBox => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from([...text].toReversed().join("")),
  decryptString: (data) => [...data.toString()].toReversed().join(""),
});

const enrolment: StoredEnrolment = {
  deviceId: "dev_1",
  workspaceName: "Acme",
  personName: "Pat",
  expectedChecks: ["disk_encryption", "firewall", "os_up_to_date"],
};

describe("the agent's store", () => {
  test("keeps the enrolment and the token, the token only encrypted", async () => {
    const { files, data } = memoryFiles();
    const store = createStore("/data", box(), files);

    await store.save(enrolment, "da1_secret");

    expect(await store.load()).toEqual({ enrolment, token: "da1_secret" });
    expect(data.get("/data/token.bin")?.toString()).not.toContain("da1_secret");
  });

  test("refuses to keep a token without the keystore", async () => {
    const store = createStore("/data", box(false), memoryFiles().files);

    await expect(store.save(enrolment, "da1_secret")).rejects.toThrow("keychain");
  });

  test("a file it cannot read is nothing, and clear removes both", async () => {
    const { files, data } = memoryFiles();
    const store = createStore("/data", box(), files);

    data.set("/data/enrolment.json", Buffer.from("{not json"));

    expect(await store.load()).toEqual({ enrolment: null, token: null });

    await store.save(enrolment, "da1_secret");
    await store.clear();

    expect(data.size).toBe(0);
  });
});
