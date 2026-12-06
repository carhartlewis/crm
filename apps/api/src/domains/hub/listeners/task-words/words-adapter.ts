import { Effect, Option, Schema } from "effect";
import { WordsUnavailable } from "../errors.ts";
import { type TaskWords, type TaskWordsInput, WORDS_JSON_SCHEMA, wordsOf } from "./words.ts";

/**
 * The model that names hub tasks through the Vercel AI Gateway's OpenAI-compatible API
 * (`AI_GATEWAY_API_KEY`), with a strict JSON Schema answer.
 */

/** The model behind the AI Gateway, injected so tests answer with fixtures. */
export interface TaskWordsWriter {
  /** Null when its answer does not fit; fails with `WordsUnavailable` when it did not answer. */
  readonly write: (input: TaskWordsInput) => Effect.Effect<TaskWords | null, WordsUnavailable>;
}

const INSTRUCTIONS = `You name one compliance task in Comp AI. The task is one kind of work, and it covers the records listed in the request. Answer with JSON:
- title: what the person must do, as an imperative of at most 60 characters, such as "Publish your 9 security policies" or "Run background checks for 3 new hires". Name the number of records when there is more than one. No quotes, no trailing period.
- description: two or three short sentences in plain English. Say what to do first and why it matters for the audit. You may name up to three records. Do not invent facts, dates, people or tools that the request does not give.`;

const decodeCompletion = Schema.decodeUnknownOption(
  Schema.Struct({
    choices: Schema.Array(
      Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) }),
    ),
  }),
);

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** The gateway writer; `fetchFn` is injected for tests. */
export function gatewayTaskWordsWriter(options: {
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl?: string;
  readonly fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}): TaskWordsWriter {
  const fetchFn = options.fetchFn ?? ((url: string, init: RequestInit) => fetch(url, init));
  const baseUrl = options.baseUrl ?? "https://ai-gateway.vercel.sh/v1";

  const write = Effect.fn("TaskWordsWriter.write")(function* (input: TaskWordsInput) {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetchFn(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: options.model,
            messages: [
              { role: "system", content: INSTRUCTIONS },
              { role: "user", content: JSON.stringify(input) },
            ],
            response_format: {
              type: "json_schema",
              json_schema: { name: "task_words", strict: true, schema: WORDS_JSON_SCHEMA },
            },
            providerOptions: { gateway: { zeroDataRetention: true } },
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        }),
      catch: (cause) =>
        new WordsUnavailable({ message: `The AI Gateway did not answer: ${messageOf(cause)}` }),
    });

    if (response.status === 429 || response.status >= 500) {
      return yield* new WordsUnavailable({
        message: `The AI Gateway answered ${response.status}.`,
      });
    }

    if (!response.ok) return null;

    // Cannot reject: a body that is not JSON reads as `null`.
    const json = yield* Effect.promise(() => response.json().catch(() => null));
    const body = Option.getOrNull(decodeCompletion(json));
    const content = body?.choices[0]?.message.content;

    return content ? wordsOf(content) : null;
  });

  return { write };
}
