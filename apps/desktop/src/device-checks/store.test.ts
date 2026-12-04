import { describe, expect, test } from "bun:test";
import type { StoredDevice } from "./shared/types.ts";
import { accountFile, createDeviceTokenStore, type SecretBox, type StoreFiles } from "./store.ts";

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

const device: StoredDevice = {
  deviceId: "dev_1",
  token: "da1_secret",
  expectedChecks: ["disk_encryption", "firewall", "os_up_to_date"],
};

const pat = { userId: "usr_pat", workspaceId: "ws_acme" };
const patElsewhere = { userId: "usr_pat", workspaceId: "ws_other" };
const sam = { userId: "usr_sam", workspaceId: "ws_acme" };

describe("the device token store", () => {
  test("keeps one token per member and workspace, only encrypted", async () => {
    const { files, data } = memoryFiles();
    const store = createDeviceTokenStore("/data", box(), files);

    await store.save(pat, device);

    expect(await store.load(pat)).toEqual(device);
    expect(await store.load(patElsewhere)).toBeNull();
    expect(await store.load(sam)).toBeNull();

    for (const bytes of data.values()) expect(bytes.toString()).not.toContain("da1_secret");

    // The file names do not list member or workspace ids.
    expect([...data.keys()].join()).not.toContain("usr_pat");
  });

  test("a file holding another pair's token is not this pair's", async () => {
    const { files, data } = memoryFiles();
    const store = createDeviceTokenStore("/data", box(), files);

    await store.save(sam, device);
    data.set(`/data/${accountFile(pat)}`, data.get(`/data/${accountFile(sam)}`) ?? Buffer.from(""));

    expect(await store.load(pat)).toBeNull();
  });

  test("refuses to keep a token without the keystore, and reads nothing then", async () => {
    const { files } = memoryFiles();

    await expect(
      createDeviceTokenStore("/data", box(false), files).save(pat, device),
    ).rejects.toThrow("keychain");
    await createDeviceTokenStore("/data", box(), files).save(pat, device);
    expect(await createDeviceTokenStore("/data", box(false), files).load(pat)).toBeNull();
  });

  test("an unreadable file is nothing, and remove drops only that pair", async () => {
    const { files, data } = memoryFiles();
    const store = createDeviceTokenStore("/data", box(), files);

    data.set(`/data/${accountFile(pat)}`, Buffer.from("{not json"));
    expect(await store.load(pat)).toBeNull();

    await store.save(pat, device);
    await store.save(patElsewhere, device);
    await store.remove(pat);

    expect(await store.load(pat)).toBeNull();
    expect(await store.load(patElsewhere)).toEqual(device);
  });
});
