import { createMemoryKv } from "@comp/core/kv";
import type { ScanTrigger } from "@comp/core/compliance";
import { integrations } from "@comp/integrations";
import type { FetchFn } from "@comp/integrations/oauth-client";
import { Effect, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import type { GoogleAdminClient } from "../../integrations/google-workspace/client.ts";
import type { SlackApi } from "../../integrations/slack/client.ts";
import { Kv } from "../../platform/kv.ts";
import { ScanQueuePort, type ScanStarter } from "../scans/scans-port.ts";
import { ScanSessionPort } from "../scans/sessions.ts";
import { VendorLogos } from "../vendors/vendor-logos.ts";
import { ApiKeyChecker, type ApiKeyCheckerService } from "./api-key-checker.ts";
import { createApiKeyChecker } from "./api-keys-adapter.ts";
import { type AwsCredentials, AwsSts, type AwsStsService } from "./aws/aws-sts.ts";
import { ConnectionSettings, type ConnectionSettingsService } from "./connection-settings.ts";
import { Connections } from "./connections.ts";
import { ConnectionStore, type ConnectionStoreService } from "./connections-store.ts";
import {
  createMemoryConnectionStore,
  type MemoryConnectionState,
} from "./connections-store-memory.ts";
import { createCredentialSealer, type LegacyCipher } from "./credentials-adapter.ts";
import { scanSessionsLayer } from "./scan-sessions.ts";
import { ConnectionUpstreams } from "./upstreams.ts";
import { makeConnectionUpstreams } from "./upstreams-adapter.ts";

/**
 * Tests only. `Connections` (and the scans' `ScanSessionPort`) from their layers over memory
 * stores, with a fake AWS that knows the roles it is given, a scan queue that records what it was
 * asked, and a `TestClock` at `TEST_NOW`.
 */

export const TEST_SECRET = "test-secret-test-secret-test-secret-1234";

/** When every `memoryConnections` runtime starts: 2026-12-03 10:00 UTC. */
export const TEST_NOW = Date.parse("2026-12-03T10:00:00Z");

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
): AwsStsService & { readonly assumed: string[] } {
  const assumed: string[] = [];

  return {
    assumed,
    principalArn: "arn:aws:iam::999999999999:role/comp-api",
    platformAccountIds: options.platformAccountIds ?? ["999999999999"],
    assumeRole: (input) =>
      Effect.sync(() => {
        const role = roles.find((candidate) => candidate.arn === input.roleArn);

        if (!role) return null;

        if (role.requiresExternalId !== false && role.externalId !== input.externalId) return null;

        assumed.push(`${input.sessionName}:${input.roleArn}`);

        const credentials: AwsCredentials = {
          accessKeyId: "ASIAFAKE",
          secretAccessKey: "fake-secret",
          sessionToken: `session-for:${input.roleArn}`,
          expiresAt: new Date("2030-01-01T00:00:00Z"),
        };

        return credentials;
      }),
    callerIdentity: (credentials) =>
      Effect.sync(() => {
        const arn = credentials.sessionToken.slice("session-for:".length);

        return { account: /::(\d{12}):/.exec(arn)?.[1] ?? "", arn };
      }),
  };
}

/** What a test may swap: the network and the phase 1 cipher. */
export interface ConnectionsOverrides {
  /** Another store, such as the Postgres adapter in an integration test. */
  readonly store?: ConnectionStoreService;
  readonly sts?: AwsStsService;
  /** The scans' queue; by default one that records in `enqueued` what it was asked. */
  readonly scans?: ScanStarter;
  readonly apiKeys?: ApiKeyCheckerService;
  readonly legacy?: LegacyCipher;
  /** For token requests and native tools; offline by default. */
  readonly fetch?: FetchFn;
  readonly googleAdmin?: (token: () => Promise<string>) => GoogleAdminClient;
  readonly slackApi?: (token: string) => SlackApi;
  readonly checkServer?: (mcpUrl: string) => Promise<boolean>;
  readonly logo?: (website: string) => Promise<string | null>;
}

// No network in tests: an app's server answers only through a test's fake.
const offline: FetchFn = async () => {
  throw new Error("offline");
};

export function memoryConnections(
  seed: Partial<MemoryConnectionState> = {},
  overrides: ConnectionsOverrides = {},
) {
  const memory = createMemoryConnectionStore(seed);
  const kv = createMemoryKv();
  const enqueued: { connectionId: string; trigger: ScanTrigger }[] = [];

  const settings: ConnectionSettingsService = {
    oauth: {
      clientName: "Comp AI",
      redirectUrl: "http://api.test/api/connections/callback",
      fetch: offline,
    },
    oauthClients: {
      slack: { id: "slack-client", secret: "slack-secret" },
      "google-admin": { id: "google-client", secret: "google-secret" },
    },
    page: new URL("http://web.test/settings/connections"),
    aws: { region: "us-east-1", templateBaseUrl: "https://templates.test" },
    entries: integrations,
    sealer: createCredentialSealer(TEST_SECRET),
    legacy: overrides.legacy ?? { open: async () => Promise.reject(new Error("not legacy")) },
  };

  const upstreams = makeConnectionUpstreams({
    oauth: settings.oauth,
    fetch: overrides.fetch ?? offline,
    logo:
      overrides.logo ??
      (async (website) => `https://storage.test/logos/${new URL(website).hostname}`),
    checkServer:
      overrides.checkServer ?? (async (mcpUrl) => mcpUrl.startsWith("https://mcp.notes.example/")),
    googleAdmin: overrides.googleAdmin,
    slackApi: overrides.slackApi,
  });

  const ports = Layer.mergeAll(
    Layer.succeed(ConnectionStore, overrides.store ?? memory.store),
    Layer.succeed(ConnectionSettings, settings),
    Layer.effect(ConnectionUpstreams, upstreams),
    Layer.succeed(AwsSts, overrides.sts ?? fakeSts([])),
    Layer.succeed(ApiKeyChecker, overrides.apiKeys ?? createApiKeyChecker({ fetch: offline })),
    Layer.succeed(Kv, kv),
    Layer.succeed(VendorLogos, { ensure: () => Effect.void, backfill: () => Effect.void }),
    Layer.succeed(
      ScanQueuePort,
      overrides.scans ?? {
        enqueue: (connectionId, trigger) =>
          Effect.sync(() => {
            enqueued.push({ connectionId, trigger });

            return { scanId: `vsc_${enqueued.length}`, active: false, txid: 1 };
          }),
      },
    ),
  );

  // One clock for the test's calls and the layer's own background work.
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(Connections.layer, scanSessionsLayer).pipe(
      Layer.provide(ports),
      Layer.provideMerge(TestClock.layer()),
    ),
  );

  const { service, sessions } = runtime.runSync(
    Effect.gen(function* () {
      return { service: yield* Connections, sessions: yield* ScanSessionPort };
    }),
  );

  let started = false;

  /** Runs an effect on the test clock; the first call sets the clock to `TEST_NOW`. */
  const run = <A, E>(effect: Effect.Effect<A, E, Connections | ScanSessionPort>) =>
    runtime.runPromise(
      Effect.suspend(() => {
        if (started) return effect;

        started = true;

        return TestClock.setTime(TEST_NOW).pipe(Effect.andThen(effect));
      }),
    );

  /** Moves the test clock on, waking what sleeps until then. */
  const advance = (millis: number) => runtime.runPromise(TestClock.adjust(millis));

  return { service, sessions, memory, kv, enqueued, run, advance };
}
