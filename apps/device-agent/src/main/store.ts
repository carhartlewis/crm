import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DeviceCheckKind } from "@comp/core/compliance";
import { Option, Schema } from "effect";
import type { StoredEnrolment } from "../shared/types.ts";

/**
 * What the agent keeps between launches: its enrolment (device, workspace and person names, the
 * expected checks) in a JSON file, and its token encrypted by the OS keystore (`safeStorage`) in
 * another. Both live in the app's user data directory, readable by this user only. A token is
 * never written in clear: without the keystore, the agent does not keep one.
 */

/** Electron's `safeStorage`, as the store uses it. */
export interface SecretBox {
  readonly isEncryptionAvailable: () => boolean;
  readonly encryptString: (text: string) => Uint8Array;
  readonly decryptString: (data: Buffer) => string;
}

/** The file operations the store needs; a test passes a memory version. */
export interface StoreFiles {
  readonly read: (path: string) => Promise<Buffer | null>;
  readonly write: (path: string, data: Uint8Array | string) => Promise<void>;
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

const Enrolment = Schema.Struct({
  deviceId: Schema.String,
  workspaceName: Schema.String,
  personName: Schema.String,
  expectedChecks: Schema.Array(DeviceCheckKind),
});

const decodeEnrolment = Schema.decodeUnknownOption(Schema.fromJsonString(Enrolment));

export interface AgentStore {
  /** The enrolment and its token; null for either that is missing or cannot be read. */
  readonly load: () => Promise<{ enrolment: StoredEnrolment | null; token: string | null }>;
  readonly save: (enrolment: StoredEnrolment, token: string) => Promise<void>;
  readonly saveToken: (token: string) => Promise<void>;
  readonly saveEnrolment: (enrolment: StoredEnrolment) => Promise<void>;
  readonly clear: () => Promise<void>;
}

export function createStore(dir: string, box: SecretBox, files: StoreFiles = nodeFiles(dir)) {
  const enrolmentPath = join(dir, "enrolment.json");
  const tokenPath = join(dir, "token.bin");

  const saveToken = async (token: string) => {
    if (!box.isEncryptionAvailable()) {
      throw new Error("The system keychain is not available, so the device cannot stay connected.");
    }

    await files.write(tokenPath, box.encryptString(token));
  };

  const saveEnrolment = (enrolment: StoredEnrolment) =>
    files.write(enrolmentPath, JSON.stringify(enrolment));

  const store: AgentStore = {
    load: async () => {
      const [rawEnrolment, rawToken] = await Promise.all([
        files.read(enrolmentPath),
        files.read(tokenPath),
      ]);

      const decoded = rawEnrolment
        ? Option.getOrNull(decodeEnrolment(rawEnrolment.toString("utf8")))
        : null;

      let token: string | null = null;

      if (rawToken && box.isEncryptionAvailable()) {
        try {
          token = box.decryptString(rawToken);
        } catch {
          token = null;
        }
      }

      return {
        enrolment: decoded ? { ...decoded, expectedChecks: [...decoded.expectedChecks] } : null,
        token,
      };
    },
    save: async (enrolment, token) => {
      await saveToken(token);
      await saveEnrolment(enrolment);
    },
    saveToken,
    saveEnrolment,
    clear: async () => {
      await Promise.all([files.remove(enrolmentPath), files.remove(tokenPath)]);
    },
  };

  return store;
}
