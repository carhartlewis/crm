import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DeviceCheckKind } from "@comp/core/compliance";
import { Option, Schema } from "effect";
import type { DeviceAccount, StoredDevice } from "./shared/types.ts";

/**
 * The device token of each member and workspace on this computer (ADR 0056). One file per pair,
 * named by a hash of the pair, holding the device id, the expected checks and the `da1_` token,
 * all encrypted by the OS keystore (`safeStorage`). Without the keystore nothing is kept. On
 * Linux, `basic_text` is no keystore: it encrypts with a password built into Chromium.
 */

/** Electron's `safeStorage`, as the store uses it. */
export interface SecretBox {
  readonly isAsyncEncryptionAvailable: () => Promise<boolean>;
  readonly encryptStringAsync: (text: string) => Promise<Uint8Array>;
  readonly decryptStringAsync: (
    data: Buffer,
  ) => Promise<{ readonly shouldReEncrypt: boolean; readonly result: string }>;
  /** Linux only: the password manager Chromium picked. */
  readonly getSelectedStorageBackend?: () => string;
}

/** Linux backends that are not an OS keystore: a fixed built-in password, or none picked yet. */
const NO_KEYSTORE_BACKENDS: ReadonlySet<string> = new Set(["basic_text", "unknown"]);

/** The file operations the store needs; a test passes a memory version. */
export interface StoreFiles {
  readonly read: (path: string) => Promise<Buffer | null>;
  readonly write: (path: string, data: Uint8Array) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
}

export const nodeFiles = (dir: string): StoreFiles => ({
  read: async (path) => {
    try {
      return await readFile(path);
    } catch {
      return null;
    }
  },
  write: async (path, data) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path, data, { mode: 0o600 });
  },
  remove: (path) => rm(path, { force: true }),
});

const Entry = Schema.Struct({
  userId: Schema.String,
  workspaceId: Schema.String,
  deviceId: Schema.String,
  token: Schema.String,
  expectedChecks: Schema.Array(DeviceCheckKind),
});

const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(Entry));

export interface DeviceTokenStore {
  /** The pair's device, or null when there is none or it cannot be read. */
  readonly load: (account: DeviceAccount) => Promise<StoredDevice | null>;
  /** Keeps the pair's device. Throws when the keystore is not available. */
  readonly save: (account: DeviceAccount, device: StoredDevice) => Promise<void>;
  readonly remove: (account: DeviceAccount) => Promise<void>;
  /** Whether an OS keystore can guard a token here; without one nothing is kept. */
  readonly available: () => Promise<boolean>;
}

/** The pair's file name: a hash, so the folder does not list user or workspace ids. */
export function accountFile(account: DeviceAccount) {
  const key = createHash("sha256")
    .update(`${account.userId}\n${account.workspaceId}`)
    .digest("hex");

  return `${key.slice(0, 32)}.bin`;
}

export function createDeviceTokenStore(
  dir: string,
  box: SecretBox,
  options: { readonly platform?: NodeJS.Platform; readonly files?: StoreFiles } = {},
): DeviceTokenStore {
  const files = options.files ?? nodeFiles(dir);
  const path = (account: DeviceAccount) => join(dir, accountFile(account));

  /** Whether a real OS keystore guards the files. Asked first, as it starts the encryptor. */
  const keystore = async () => {
    if (!(await box.isAsyncEncryptionAvailable())) return false;

    if (options.platform !== "linux") return true;

    const backend = box.getSelectedStorageBackend?.();

    return backend !== undefined && !NO_KEYSTORE_BACKENDS.has(backend);
  };

  const encrypt = async (account: DeviceAccount, text: string) => {
    await files.write(path(account), await box.encryptStringAsync(text));
  };

  return {
    load: async (account) => {
      const raw = await files.read(path(account));

      if (!raw || !(await keystore())) return null;

      let decrypted: { readonly shouldReEncrypt: boolean; readonly result: string };

      try {
        decrypted = await box.decryptStringAsync(raw);
      } catch {
        return null;
      }

      const text = decrypted.result;
      const entry = Option.getOrNull(decodeEntry(text));

      // A file that names another pair is not this pair's token.
      if (!entry || entry.userId !== account.userId || entry.workspaceId !== account.workspaceId)
        return null;

      // The keystore's key was rotated: the file is written again under the new one.
      if (decrypted.shouldReEncrypt) await encrypt(account, text).catch(() => undefined);

      return {
        deviceId: entry.deviceId,
        token: entry.token,
        expectedChecks: [...entry.expectedChecks],
      };
    },
    save: async (account, device) => {
      if (!(await keystore())) {
        throw new Error("The system keychain is not available, so device checks cannot stay on.");
      }

      const entry: typeof Entry.Type = {
        userId: account.userId,
        workspaceId: account.workspaceId,
        deviceId: device.deviceId,
        token: device.token,
        expectedChecks: [...device.expectedChecks],
      };

      await encrypt(account, JSON.stringify(entry));
    },
    remove: (account) => files.remove(path(account)),
    available: keystore,
  };
}
