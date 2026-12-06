import { isTaskKindRef, itemsOfValue, taskKindByRef, wordsBasisOf } from "@comp/compliance/tasks";
import type { Db } from "@comp/core/db";
import { Effect } from "effect";
import type { Listener, ListenerSpec } from "../../listener.ts";
import { prepareStep, step } from "../run.ts";
import { readTask } from "./task-words-pg.ts";
import type { TaskWordsWriter } from "./words-adapter.ts";
import type { TaskWords } from "./words.ts";

/**
 * `task-words` (ADR 0059): a hub task is one task per kind of work, and its records are its
 * items. When a task opens, or its records change, `prepare` asks the model through the AI
 * Gateway for a title and a short description that fit the records it covers now; `apply` writes
 * them through `TaskWriter` if the task still covers the same records. A `Schema` checks the
 * answer. Without `AI_GATEWAY_API_KEY`, or with an answer that does not fit, the fixed words of
 * the task's kind stay. The task's records, dates, priority and closing never come from the model.
 */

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

const prepareOne = Effect.fnUntraced(function* (
  deps: TaskWordsDeps,
  writer: TaskWordsWriter,
  workspaceId: string,
  taskId: string,
) {
  const task = yield* readTask(deps.db, workspaceId, taskId);

  if (!task || (task.status !== "open" && task.status !== "in_progress")) return null;

  const kind = isTaskKindRef(task.subjectRef) ? taskKindByRef(task.subjectRef) : null;

  if (!kind) return null;

  const items = itemsOfValue(task.items);
  const basis = wordsBasisOf(items);

  if (items.length === 0 || task.wordsBasis === basis) return null;

  const words = yield* writer.write({
    kind: { title: kind.title, closesWhen: kind.closesWhen },
    items: items.slice(0, MAX_ITEMS).map((item) => ({ title: item.title, dueAt: item.due_at })),
  });

  return words ? ({ taskId, basis, words } satisfies PreparedWords) : null;
});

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
      // A failure keeps its own message, with no label.
      prepareStep(
        "",
        Effect.gen(function* () {
          const { writer } = deps;

          if (!writer) return [];

          const prepared: PreparedWords[] = [];

          // One model call after another.
          for (const taskId of new Set(events.map((event) => event.subjectId))) {
            const words = yield* prepareOne(deps, writer, ctx.workspaceId, taskId);

            if (words) prepared.push(words);
          }

          return prepared;
        }),
      ),
    apply: (_events, prepared, ctx) =>
      step(
        "task-words",
        Effect.gen(function* () {
          // One task after another.
          for (const entry of prepared) {
            const task = yield* readTask(ctx.tx, ctx.workspaceId, entry.taskId);

            // Records that changed since `prepare` get words of their own from their own event.
            if (!task || wordsBasisOf(itemsOfValue(task.items)) !== entry.basis) continue;

            yield* ctx.writers.tasks.words(ctx, entry.taskId, {
              title: entry.words.title,
              description: entry.words.description,
              basis: entry.basis,
            });
          }
        }),
      ),
  };
}
