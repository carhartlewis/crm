/**
 * The slice of `@vercel/sandbox` the scan and pentest runners use (spec 9.1.5, 9.2), so the API
 * passes the SDK (`vercel-sdk-adapter.ts`) and tests pass a fake. Its calls are Promises: only
 * the runner adapters call them, each as one named effect.
 */

export type SandboxNetworkPolicy = "deny-all" | { readonly allow: readonly string[] };

export interface SandboxHandle {
  runCommand(params: {
    readonly cmd: string;
    readonly args: string[];
    readonly env?: Record<string, string>;
    readonly sudo?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly exitCode: number | null }>;
  readFileToBuffer(
    file: { readonly path: string },
    opts?: { readonly signal?: AbortSignal },
  ): Promise<Uint8Array | null>;
  updateNetworkPolicy(
    policy: SandboxNetworkPolicy,
    opts?: { readonly signal?: AbortSignal },
  ): Promise<object | string>;
  snapshot(opts?: {
    readonly expiration?: number;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly snapshotId: string }>;
  stop(opts?: { readonly signal?: AbortSignal }): Promise<object>;
}

export interface SandboxCreate {
  readonly runtime?: string;
  readonly source?: { readonly type: "snapshot"; readonly snapshotId: string };
  readonly resources: { readonly vcpus: number };
  readonly timeout: number;
  readonly networkPolicy: SandboxNetworkPolicy;
  readonly persistent: false;
  readonly signal?: AbortSignal;
}

export interface SandboxSdk {
  readonly create: (params: SandboxCreate) => Promise<SandboxHandle>;
}

/** Where a base snapshot's id lives between runs (Redis in the API). */
export interface SnapshotStore {
  readonly get: (name: string) => Promise<string | null>;
  readonly set: (name: string, snapshotId: string, ttlSeconds: number) => Promise<void>;
}

/** The team credentials a sandbox SDK is built from. */
export interface SandboxCredentials {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}
