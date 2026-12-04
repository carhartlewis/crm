import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

/** Replaces `fetch` in tests; no spec reaches the real code.storage. */
export type CodeStorageFetch = (url: URL, init: RequestInit) => Promise<globalThis.Response>;

const REQUEST_TIMEOUT_MS = 30_000;

/** The real `fetch`: no redirects, so a token never follows one to another origin. */
export const defaultCodeStorageFetch: CodeStorageFetch = (url, init) =>
  fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

/** The branch every workflow's versions live on. */
export const DEFAULT_BRANCH = "main";

/** What a token may do; one scope never includes another. */
export type CodeStorageScope = "git:read" | "git:write" | "repo:write";

/** A token lasts at most this long: a restricted key allows no more. */
export const MAX_TOKEN_SECONDS = 3600;

/** A token for one API call needs minutes at most. */
const CALL_TOKEN_SECONDS = 300;

const GIT_AUTHOR = { name: "Comp AI", email: "eve@comp.invalid" };

/** A failed code.storage call: the status and code only, never a token, URL or body. */
export class CodeStorageError extends Error {
  override readonly name = "CodeStorageError";

  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`code.storage answered ${status} ${code}`);
  }
}

/** code.storage is not set up in this environment. */
export class CodeStorageNotConfiguredError extends Error {
  override readonly name = "CodeStorageNotConfiguredError";

  constructor() {
    super("code.storage is not configured.");
  }
}

export type CodeStorageSettings = {
  org: string;
  privateKey: string;
  /** Put in front of each workflow's repository name, such as `dev-` for local testing. */
  prefix?: string;
};

const keys = new Map<string, Promise<CryptoKey>>();

function signingKey(pem: string): Promise<CryptoKey> {
  let key = keys.get(pem);

  if (!key) {
    key = importPKCS8(pem, "ES256");
    keys.set(pem, key);
  }

  return key;
}

/**
 * An ES256 token for one repository. `iss` is the organization, `repo` pins
 * the one repository, and `exp` is at most an hour out.
 * https://code.storage/docs/platform/authentication
 */
export async function signCodeStorageToken(
  settings: Pick<CodeStorageSettings, "org" | "privateKey">,
  claims: {
    repo: string;
    scopes: readonly CodeStorageScope[];
    seconds: number;
    subject: string;
  },
  nowMs = Date.now(),
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(nowMs / 1000);
  const seconds = Math.min(claims.seconds, MAX_TOKEN_SECONDS);

  const token = await new SignJWT({
    repo: claims.repo,
    scopes: [...claims.scopes],
  })
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setIssuer(settings.org)
    .setSubject(claims.subject)
    .setIssuedAt(iat)
    .setExpirationTime(iat + seconds)
    .sign(await signingKey(settings.privateKey));

  return { token, expiresAt: new Date((iat + seconds) * 1000) };
}

const commitWritten = z.object({
  commit: z.object({ commit_sha: z.string().min(1) }),
});

const filesList = z.object({
  entries: z.array(z.object({ path: z.string(), type: z.string() })),
});

const commitsList = z.object({
  commits: z.array(z.object({ sha: z.string().min(1) })),
});

/**
 * A failure's code: the problem body's `code`, or, for a commit write that
 * fails with `{ result: { status } }` and no `code`, that status.
 */
const problem = z
  .object({
    code: z.string().optional(),
    result: z.object({ status: z.string() }).optional(),
  })
  .transform((body) => ({
    code: body.code ?? body.result?.status ?? "unknown",
  }))
  .catch({ code: "unknown" });

/**
 * One region's code.storage account over its REST API: one repository per
 * workflow, created on first use, written with whole-file commits and read
 * back for runs. Every call signs its own short token for one repository and
 * scope; the private key never leaves this class, and no token, remote URL
 * or response body is logged or put in an error.
 * https://code.storage/docs/api/overview
 */
export class CodeStorage {
  constructor(
    private readonly settings: CodeStorageSettings,
    private readonly send: CodeStorageFetch = defaultCodeStorageFetch,
  ) {}

  /** The repository of a workflow: the prefix, then its ID. */
  repoName(workflowId: string): string {
    return `${this.settings.prefix ?? ""}${workflowId}`;
  }

  /** Where a clone reads the repository from. The URL holds no token. */
  repoUrl(repo: string): string {
    return `https://${this.settings.org}.code.storage/${repo}.git`;
  }

  /**
   * Creates the repository if it is missing (`POST /api/repos`, scope
   * `repo:write`; 201 for a new one, 200 for an existing one). Safe to repeat.
   */
  async provision(repo: string): Promise<void> {
    await this.request(repo, ["repo:write"], "POST", "/api/repos", {
      body: JSON.stringify({ repo_name: repo, default_branch: DEFAULT_BRANCH }),
      contentType: "application/json",
      expected: [200, 201],
    });
  }

  /**
   * Commits whole files to `main` (`POST /api/repos/{repo}/commit-pack`,
   * scope `git:write`, NDJSON: one metadata line, then one base64 chunk per
   * file). With `expectedHead` the write happens only if `main` is at that
   * commit; otherwise it fails with 409 `ref_guard_failed`. The guard needs
   * an existing `main`. `deletes` lists paths the same commit removes.
   * @returns the new commit's SHA.
   */
  async commit(
    repo: string,
    files: Readonly<Record<string, string>>,
    message: string,
    expectedHead?: string,
    deletes: readonly string[] = [],
    author: { name: string; email: string } = GIT_AUTHOR,
  ): Promise<string> {
    const paths = Object.keys(files);

    const lines = [
      {
        metadata: {
          target_branch: DEFAULT_BRANCH,
          ...(expectedHead === undefined ? undefined : { expected_target_sha: expectedHead }),
          commit_message: message,
          author,
          files: [
            ...paths.map((path, index) => ({
              path,
              operation: "upsert",
              content_id: `blob-${index}`,
              mode: "100644",
            })),
            ...deletes.map((path) => ({ path, operation: "delete" })),
          ],
        },
      },
      ...paths.map((path, index) => ({
        blob_chunk: {
          content_id: `blob-${index}`,
          data: Buffer.from(files[path] ?? "", "utf8").toString("base64"),
          eof: true,
        },
      })),
    ];

    const response = await this.request(
      repo,
      ["git:write"],
      "POST",
      `${repoPath(repo)}/commit-pack`,
      {
        body: lines.map((line) => JSON.stringify(line)).join("\n"),
        contentType: "application/x-ndjson",
        expected: [201],
      },
    );

    return commitWritten.parse(await response.json()).commit.commit_sha;
  }

  /** The tip of `main` (`git:read`), or null before the first commit. */
  async head(repo: string): Promise<string | null> {
    try {
      const response = await this.request(repo, ["git:read"], "GET", `${repoPath(repo)}/commits`, {
        query: { branch: DEFAULT_BRANCH, limit: "1" },
        expected: [200],
      });

      return commitsList.parse(await response.json()).commits[0]?.sha ?? null;
    } catch (error) {
      if (error instanceof CodeStorageError && isMissingBranch(error)) return null;

      throw error;
    }
  }

  /**
   * Every file path of the tree at `ref` (default: the head of `main`;
   * `git:read`). No paths before the first commit.
   */
  async files(repo: string, ref: string = DEFAULT_BRANCH): Promise<string[]> {
    try {
      const response = await this.request(repo, ["git:read"], "GET", `${repoPath(repo)}/files`, {
        query: { ref, recursive: "true" },
        expected: [200],
      });

      return filesList
        .parse(await response.json())
        .entries.filter((entry) => entry.type === "blob")
        .map((entry) => entry.path);
    } catch (error) {
      if (error instanceof CodeStorageError && isMissingBranch(error)) return [];

      throw error;
    }
  }

  async read(repo: string, path: string, ref: string) {
    const response = await this.request(repo, ["git:read"], "GET", repoPath(repo) + "/file", {
      query: { path, ref },
      expected: [200],
    });

    return response.text();
  }

  /** One call on `api.<org>.code.storage` with a fresh token for `repo` and `scopes`. */
  private async request(
    repo: string,
    scopes: readonly CodeStorageScope[],
    method: "GET" | "POST",
    path: string,
    options: {
      body?: string;
      contentType?: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
      expected: readonly number[];
    },
  ): Promise<globalThis.Response> {
    const { token } = await signCodeStorageToken(this.settings, {
      repo,
      scopes,
      seconds: CALL_TOKEN_SECONDS,
      subject: "comp-eve",
    });

    const url = new URL(path, `https://api.${this.settings.org}.code.storage`);

    for (const [name, value] of Object.entries(options.query ?? {}))
      url.searchParams.set(name, value);

    const headers = new Headers({
      authorization: `Bearer ${token}`,
      ...options.headers,
    });

    if (options.body !== undefined)
      headers.set("content-type", options.contentType ?? "text/plain");

    const response = await this.send(url, {
      method,
      headers,
      body: options.body,
    });

    if (options.expected.includes(response.status)) return response;

    const failure = problem.parse(await response.json().catch(() => null));

    throw new CodeStorageError(response.status, failure.code);
  }
}

/** `/api/repos/{repo}`, the name as one path segment. */
function repoPath(repo: string): string {
  return `/api/repos/${encodeURIComponent(repo)}`;
}

/** A repository with no `main` yet answers 404 `branch_not_found` or `ref_not_found`. */
function isMissingBranch(error: CodeStorageError): boolean {
  return (
    error.status === 404 && (error.code === "branch_not_found" || error.code === "ref_not_found")
  );
}

/**
 * code.storage refuses a commit whose files match the head of the branch with 412
 * `precondition_failed`; the ref guard (`expectedHead`) fails with 409 instead. The files are
 * already stored, so a caller that only keeps history can treat it as done.
 */
export function isUnchangedCommit(error: CodeStorageError): boolean {
  return error.status === 412 && error.code === "precondition_failed";
}

export function codeStorage(org?: string, pem?: string) {
  if (!org && !pem) return null;

  if (!org || !pem || !/^[a-z0-9][a-z0-9-]*$/.test(org)) throw new CodeStorageNotConfiguredError();

  return new CodeStorage({ org, privateKey: pem.replaceAll("\\n", "\n") });
}
