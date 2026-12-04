import { isTaskKindRef, itemsOfValue, taskKindByRef, wordsBasisOf } from "@comp/compliance/tasks";
import type { Db } from "@comp/core/db";
import { Effect, Option, Schema } from "effect";
import { ListenerError, type Listener, type ListenerSpec } from "../listener.ts";
import { step } from "./run.ts";

/**
 * `task-words` (ADR 0059): a hub task is one task per kind of work, and its records are its
 * items. When a task opens, or its records change, `prepare` asks the model through the AI
 * Gateway for a title and a short description that fit the records it covers now; `apply` writes
 * them through `TaskWriter` if the task still covers the same records. A `Schema` checks the
 * answer. Without `AI_GATEWAY_API_KEY`, or with an answer that does not fit, the fixed words of
 * the task's kind stay. The task's records, dates, priority and closing never come from the model.
 */

/** What the model writes for a task. Unknown fields are refused. */
export const TaskWords = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(600)),
});

export type TaskWords = typeof TaskWords.Type;

const decodeWords = Schema.decodeUnknownOption(Schema.fromJsonString(TaskWords));

/** The model's JSON answer as words, or null when it does not fit the schema exactly. */
export const wordsOf = (json: string) =>
  Option.getOrNull(decodeWords(json, { onExcessProperty: "error" }));

export const WORDS_JSON_SCHEMA = Schema.toJsonSchemaDocument(TaskWords).schema;

/** Why the model could not be reached; the delivery retries with backoff. */
export class WordsUnavailable extends Error {
  override readonly name = "WordsUnavailable";
}

export interface TaskWordsInput {
  /** The kind's fixed title and closing line. */
  readonly kind: { readonly title: string; readonly closesWhen: string };
  /** The records the task covers, by due date. */
  readonly items: readonly { readonly title: string; readonly dueAt: string | null }[];
}

/** The model behind the AI Gateway, injected so tests answer with fixtures. */
export interface TaskWordsWriter {
  /** Null when its answer does not fit; throws `WordsUnavailable` when it did not answer. */
  readonly write: (input: TaskWordsInput) => Promise<TaskWords | null>;
}

export interface TaskWordsDeps {
  readonly db: Db;
  /** Null without `AI_GATEWAY_API_KEY`: tasks keep their fixed words. */
  readonly writer: TaskWordsWriter | null;
}

interface PreparedWords {
  readonly taskId: string;
  readonly basis: string;
  readonly words: TaskWords;
}

/** Records the model reads at most; the description says how many there are. */
const MAX_ITEMS = 40;

async function prepareOne(
  deps: TaskWordsDeps,
  writer: TaskWordsWriter,
  workspaceId: string,
  taskId: string,
): Promise<PreparedWords | null> {
  const task = await deps.db.orm.public.Task.where({ workspaceId, id: taskId }).first();

  if (!task || (task.status !== "open" && task.status !== "in_progress")) return null;

  const kind = isTaskKindRef(task.subjectRef) ? taskKindByRef(task.subjectRef) : null;

  if (!kind) return null;

  const items = itemsOfValue(task.items);
  const basis = wordsBasisOf(items);

  if (items.length === 0 || task.wordsBasis === basis) return null;

  const words = await writer.write({
    kind: { title: kind.title, closesWhen: kind.closesWhen },
    items: items.slice(0, MAX_ITEMS).map((item) => ({ title: item.title, dueAt: item.due_at })),
  });

  return words ? { taskId, basis, words } : null;
}

/** Its id, version and events, without deps: the check presets read them (ADR 0057). */
export const TASK_WORDS_SPEC = {
  id: "task-words",
  version: 1,
  events: ["task.created", "task.items_changed"],
} as const satisfies ListenerSpec;

export function makeTaskWords(deps: TaskWordsDeps): Listener<readonly PreparedWords[]> {
  return {
    ...TASK_WORDS_SPEC,
    emits: [],
    prepare: (events, ctx) =>
      Effect.tryPromise({
        try: async () => {
          const { writer } = deps;

          if (!writer) return [];

          const prepared: PreparedWords[] = [];

          for (const taskId of new Set(events.map((event) => event.subjectId))) {
            // oxlint-disable-next-line no-await-in-loop -- one model call after another.
            const words = await prepareOne(deps, writer, ctx.workspaceId, taskId);

            if (words) prepared.push(words);
          }

          return prepared;
        },
        catch: (cause) =>
          new ListenerError({
            code: "upstream",
            message: cause instanceof Error ? cause.message : String(cause),
          }),
      }),
    apply: (_events, prepared, ctx) =>
      step("task-words", async () => {
        for (const entry of prepared) {
          // oxlint-disable-next-line no-await-in-loop -- one task after another.
          const task = await ctx.tx.orm.public.Task.where({
            workspaceId: ctx.workspaceId,
            id: entry.taskId,
          }).first();

          // Records that changed since `prepare` get words of their own from their own event.
          if (!task || wordsBasisOf(itemsOfValue(task.items)) !== entry.basis) continue;

          // oxlint-disable-next-line no-await-in-loop -- as above.
          await ctx.writers.tasks.words(ctx, entry.taskId, {
            title: entry.words.title,
            description: entry.words.description,
            basis: entry.basis,
          });
        }
      }),
  };
}

const INSTRUCTIONS = `You name one compliance task in Comp AI. The task is one kind of work, and it covers the records listed in the request. Answer with JSON:
- title: what the person must do, as an imperative of at most 60 characters, such as "Publish your 9 security policies" or "Run background checks for 3 new hires". Name the number of records when there is more than one. No quotes, no trailing period.
- description: two or three short sentences in plain English. Say what to do first and why it matters for the audit. You may name up to three records. Do not invent facts, dates, people or tools that the request does not give.`;

/**
 * The writer through the Vercel AI Gateway's OpenAI-compatible API (`AI_GATEWAY_API_KEY`), with
 * a strict JSON Schema answer. `fetchFn` is injected for tests.
 */
export function gatewayTaskWordsWriter(options: {
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl?: string;
  readonly fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}): TaskWordsWriter {
  const fetchFn = options.fetchFn ?? ((url: string, init: RequestInit) => fetch(url, init));
  const baseUrl = options.baseUrl ?? "https://ai-gateway.vercel.sh/v1";

  return {
    write: async (input) => {
      let response: Response;

      try {
        response = await fetchFn(`${baseUrl}/chat/completions`, {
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
        });
      } catch (cause) {
        throw new WordsUnavailable(
          `The AI Gateway did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }

      if (response.status === 429 || response.status >= 500) {
        throw new WordsUnavailable(`The AI Gateway answered ${response.status}.`);
      }

      if (!response.ok) return null;

      const body = Option.getOrNull(decodeCompletion(await response.json().catch(() => null)));
      const content = body?.choices[0]?.message.content;

      return content ? wordsOf(content) : null;
    },
  };
}

const decodeCompletion = Schema.decodeUnknownOption(
  Schema.Struct({
    choices: Schema.Array(
      Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) }),
    ),
  }),
);
