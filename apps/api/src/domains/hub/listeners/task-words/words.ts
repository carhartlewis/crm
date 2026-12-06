import { Option, Schema } from "effect";

/** What the model writes for a hub task (ADR 0059), and what it reads to write it. */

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

export interface TaskWordsInput {
  /** The kind's fixed title and closing line. */
  readonly kind: { readonly title: string; readonly closesWhen: string };
  /** The records the task covers, by due date. */
  readonly items: readonly { readonly title: string; readonly dueAt: string | null }[];
}
