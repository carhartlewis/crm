import { EMPTY_RECALL, type Recall } from "@comp/memory/recall";
import { Option, Schema } from "effect";

/**
 * Comp AI's memory endpoints (`/api/agent/memory/*`), with the user's gateway token. The token
 * names the workspace; the memory store's key never reaches the agent (ADR 0014).
 */

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface CompMemoryOptions {
  readonly apiUrl: string;
  /** The user's gateway token, or null when there is none. Must never start a sign-in. */
  readonly token: () => Promise<string | null>;
  readonly fetch?: Fetch;
}

const Strings = Schema.Array(Schema.String);

const RecallBody = Schema.Struct({
  preferences: Schema.optional(Schema.Array(Schema.String)),
  workspace: Schema.Struct({ name: Schema.String, profile: Strings, relevant: Strings }),
  companies: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      domain: Schema.NullOr(Schema.String),
      profile: Strings,
      relevant: Strings,
    }),
  ),
});

const Companies = Schema.Array(
  Schema.Struct({ id: Schema.String, name: Schema.String, domain: Schema.NullOr(Schema.String) }),
);

const Hits = Schema.Array(
  Schema.Struct({
    factId: Schema.String,
    text: Schema.String,
    companyId: Schema.NullOr(Schema.String),
  }),
);

export type CompCompany = (typeof Companies.Type)[number];

export type MemoryHit = (typeof Hits.Type)[number];

export class CompMemoryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "CompMemoryError";
  }
}

/** Without `companyId`, the member's own company. */
export type MemorySearch = { query: string; companyId?: string; scope?: "personal" };

export type MemoryNote = {
  scope?: "personal";
  text: string;
  kind: "agent_fact" | "email";
  companyId?: string;
  replaces?: string;
};

export type MemoryForget = { factId: string; companyId?: string };

export interface CompMemory {
  /** Never throws: no token, an unreachable Comp AI or a bad answer recall nothing. */
  recall(query: string, signal?: AbortSignal): Promise<Recall>;
  companies(signal?: AbortSignal): Promise<readonly CompCompany[]>;
  search(input: MemorySearch): Promise<readonly MemoryHit[]>;
  remember(input: MemoryNote): Promise<void>;
  forget(input: MemoryForget): Promise<void>;
}

/** What Comp AI sends with a refusal. */
const Failure = Schema.Struct({ message: Schema.String });

/** A request body: the memory endpoints take flat objects of strings. */
type RequestBody = Readonly<Record<string, string | undefined>>;

async function decoded<T>(schema: Schema.Codec<T>, response: Response) {
  const body = response.status === 204 ? null : await response.json();

  return Option.getOrElse(Schema.decodeUnknownOption(schema)(body), () => {
    throw new CompMemoryError(502, "Comp AI sent an answer memory can't read.");
  });
}

export function compMemory(options: CompMemoryOptions): CompMemory {
  const fetchImpl = options.fetch ?? fetch;

  const call = async (
    method: "GET" | "POST",
    path: string,
    body?: RequestBody,
    signal?: AbortSignal,
  ) => {
    const token = await options.token();

    if (!token) throw new CompMemoryError(401, "Sign the assistant in to Comp AI first.");

    const headers = new Headers({ authorization: `Bearer ${token}`, accept: "application/json" });

    const init: RequestInit = {
      method,
      headers,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
      redirect: "error",
    };

    if (body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(body);
    }

    const response = await fetchImpl(new URL(path, options.apiUrl).href, init);

    if (!response.ok) {
      const failure = Schema.decodeUnknownOption(Failure)(await response.json().catch(() => ({})));

      const message = Option.match(failure, {
        onSome: (parsed) => parsed.message,
        onNone: () => `Comp AI answered ${response.status}.`,
      });

      throw new CompMemoryError(response.status, message);
    }

    return response;
  };

  return {
    async recall(query, signal) {
      try {
        return await decoded(
          RecallBody,
          await call("POST", "/api/agent/memory/recall", { query }, signal),
        );
      } catch {
        return EMPTY_RECALL;
      }
    },
    companies: async (signal) =>
      decoded(Companies, await call("GET", "/api/agent/memory/companies", undefined, signal)),
    search: async (input) => decoded(Hits, await call("POST", "/api/agent/memory/search", input)),
    remember: async (input) => {
      await call("POST", "/api/agent/memory/remember", input);
    },
    forget: async (input) => {
      await call("POST", "/api/agent/memory/forget", input);
    },
  };
}
