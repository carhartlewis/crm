import { createMemoryKv } from "@comp/core/kv";
import type { ScanTrigger } from "@comp/core/compliance";
import { type ConnectionsDependencies, makeConnections } from "../Connections.ts";
import { createCredentialSealer } from "../credentials.ts";
import type { AwsCredentials, AwsSts } from "./aws.ts";
import { createMemoryConnectionStore, type MemoryConnectionState } from "./store-memory.ts";

/**
 * Tests only. `Connections` over memory stores, with a fake AWS that knows the roles it is given
 * and a scan queue that records what it was asked.
 */

export const TEST_SECRET = "test-secret-test-secret-test-secret-1234";

/** A role the fake STS knows: who may assume it, and whether it checks the external id. */
export interface FakeRole {
  readonly arn: string;
  readonly externalId: string;
  /** False: AWS gives it with any external id (a trust policy without the condition). */
  readonly requiresExternalId?: boolean;
}

export function fakeSts(
  roles: FakeRole[],
  options: { readonly platformAccountIds?: readonly string[] } = {},
): AwsSts & { readonly assumed: string[] } {
  const assumed: string[] = [];

  return {
    assumed,
    principalArn: "arn:aws:iam::999999999999:role/comp-api",
    platformAccountIds: options.platformAccountIds ?? ["999999999999"],
    assumeRole: async (input) => {
      const role = roles.find((candidate) => candidate.arn === input.roleArn);

      if (!role) return null;

      if (role.requiresExternalId !== false && role.externalId !== input.externalId) return null;

      assumed.push(`${input.sessionName}:${input.roleArn}`);

      return {
        accessKeyId: "ASIAFAKE",
        secretAccessKey: "fake-secret",
        sessionToken: `session-for:${input.roleArn}`,
        expiresAt: new Date("2030-01-01T00:00:00Z"),
      } satisfies AwsCredentials;
    },
    callerIdentity: async (credentials) => {
      const arn = credentials.sessionToken.slice("session-for:".length);

      return { account: /::(\d{12}):/.exec(arn)?.[1] ?? "", arn };
    },
  };
}

export function memoryConnections(
  seed: Partial<MemoryConnectionState> = {},
  overrides: Partial<ConnectionsDependencies> = {},
) {
  const memory = createMemoryConnectionStore(seed);
  const kv = createMemoryKv();
  const enqueued: { connectionId: string; trigger: ScanTrigger }[] = [];
  let ids = 0;
  let states = 0;

  const service = makeConnections({
    store: memory.store,
    kv,
    sealer: createCredentialSealer(TEST_SECRET),
    legacy: { open: async () => Promise.reject(new Error("not a legacy value")) },
    oauth: {
      clientName: "Comp AI",
      redirectUrl: "http://api.test/api/connections/callback",
      // No network in tests: an MCP server's discovery fails unless a test brings a fake.
      fetch: async () => {
        throw new Error("offline");
      },
    },
    oauthClients: {
      slack: { id: "slack-client", secret: "slack-secret" },
      "google-admin": { id: "google-client", secret: "google-secret" },
    },
    page: new URL("http://web.test/settings/connections"),
    now: () => new Date("2026-12-03T10:00:00Z"),
    newState: () => `state_${++states}`,
    newId: (prefix) => `${prefix}_${String(++ids).padStart(24, "0")}`,
    checkServer: async (mcpUrl) => mcpUrl.startsWith("https://mcp.notes.example/"),
    logo: async (website) => `https://storage.test/logos/${new URL(website).hostname}`,
    sts: fakeSts([]),
    aws: { region: "us-east-1", templateBaseUrl: "https://templates.test" },
    scans: {
      enqueue: async (connectionId, trigger) => {
        enqueued.push({ connectionId, trigger });

        return { scanId: `vsc_${enqueued.length}`, active: false, txid: 1 };
      },
    },
    sleep: async () => {},
    ...overrides,
  });

  return { service, memory, kv, enqueued };
}
