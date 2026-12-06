import { describe, expect, test } from "bun:test";
import { applyItemOps, type TaskOp, wordsBasisOf } from "@comp/compliance/tasks";
import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import type { ListenerCtx } from "../../listener.ts";
import type { WriteScope } from "../../writers/emit-pg.ts";
import { WordsUnavailable } from "../errors.ts";
import { makeTaskWords } from "./task-words.ts";
import { gatewayTaskWordsWriter } from "./words-adapter.ts";
import { type TaskWordsInput, wordsOf } from "./words.ts";

const now = new Date("2026-12-04T12:00:00.000Z");

const ensure = (subjectRef: string, title: string): Extract<TaskOp, { op: "ensure" }> => ({
  op: "ensure",
  task: {
    rule: "fail_signal",
    subjectRef,
    title,
    closesWhen: "Closes when it is published.",
    assigneeUserId: "usr_1",
    dueAt: null,
    priority: "normal",
    links: {},
  },
});

const { items } = applyItemOps(
  [],
  [ensure("signal:policy:a", "Fix Backup Policy"), ensure("signal:policy:b", "Fix Access Policy")],
  now,
);

const words = { title: "Publish your 2 policies", description: "Approve and publish them." };

interface TaskRow {
  readonly id: string;
  readonly status: string;
  readonly subjectRef: string;
  readonly items: typeof items;
  readonly wordsBasis: string | null;
}

/** A task row as `prepare` and `apply` read it. */
const taskRow = (overrides: Partial<TaskRow> = {}): TaskRow => ({
  id: "tsk_1",
  status: "open",
  subjectRef: "kind:fail_signal:policy",
  items,
  wordsBasis: null,
  ...overrides,
});

/** A database whose `Task.where(...).first()` answers with `row`. */
const dbWith = (row: TaskRow | null) =>
  // SAFETY: the listener reads only `orm.public.Task.where(...).first()`.
  ({ orm: { public: { Task: { where: () => ({ first: async () => row }) } } } }) as never;

const event: HubEvent = {
  id: "evt_1",
  actorUserId: null,
  workspaceId: "ws_1",
  type: "task.created",
  subjectId: "tsk_1",
  payload: { producer: "hub:tasks", priority: "normal" },
  depth: 0,
  occurredAt: now,
};

describe("task words (ADR 0059)", () => {
  test("words that fit the schema decode; anything else is refused", () => {
    expect(wordsOf(JSON.stringify(words))).toEqual(words);
    expect(wordsOf(JSON.stringify({ ...words, status: "done" }))).toBeNull();
    expect(wordsOf(JSON.stringify({ ...words, title: "x".repeat(81) }))).toBeNull();
    expect(wordsOf("not json")).toBeNull();
  });

  test("prepare asks for words of the records the task covers, and skips what it named", async () => {
    const asked: TaskWordsInput[] = [];

    const writer = {
      write: (input: TaskWordsInput) =>
        Effect.sync(() => {
          asked.push(input);

          return words;
        }),
    };

    const listener = makeTaskWords({ db: dbWith(taskRow()), writer });

    const prepared = await Effect.runPromise(
      listener.prepare?.([event], { workspaceId: "ws_1", now }) ?? Effect.succeed([]),
    );

    expect(prepared).toEqual([{ taskId: "tsk_1", basis: wordsBasisOf(items), words }]);
    expect(asked[0]?.kind.title).toBe("Publish and approve policies");
    expect(asked[0]?.items.map((item) => item.title)).toEqual([
      "Fix Backup Policy",
      "Fix Access Policy",
    ]);

    // Named for these records already, or closed: no call.
    const again = await Promise.all(
      [taskRow({ wordsBasis: wordsBasisOf(items) }), taskRow({ status: "done" })].map((row) =>
        Effect.runPromise(
          makeTaskWords({ db: dbWith(row), writer }).prepare?.([event], {
            workspaceId: "ws_1",
            now,
          }) ?? Effect.succeed([]),
        ),
      ),
    );

    expect(again).toEqual([[], []]);
    expect(asked).toHaveLength(1);
  });

  test("apply writes the words only while the task covers the same records", async () => {
    const written: string[] = [];

    const ctxWith = (row: TaskRow): ListenerCtx =>
      // SAFETY: apply reads the task and calls `writers.tasks.words`, nothing else.
      ({
        tx: dbWith(row),
        workspaceId: "ws_1",
        now,
        emit: async () => {},
        tally: () => {},
        writers: {
          tasks: {
            words: (_scope: WriteScope, taskId: string) =>
              Effect.sync(() => {
                written.push(taskId);
              }),
          },
        },
      }) as never;

    const listener = makeTaskWords({ db: dbWith(null), writer: null });
    const prepared = [{ taskId: "tsk_1", basis: wordsBasisOf(items), words }];

    await Effect.runPromise(listener.apply([event], prepared, ctxWith(taskRow())));
    await Effect.runPromise(
      listener.apply([event], prepared, ctxWith(taskRow({ items: items.slice(1) }))),
    );

    expect(written).toEqual(["tsk_1"]);
  });

  test("without the gateway, tasks keep their fixed words", async () => {
    const listener = makeTaskWords({ db: dbWith(taskRow()), writer: null });

    expect(
      await Effect.runPromise(
        listener.prepare?.([event], { workspaceId: "ws_1", now }) ?? Effect.succeed([]),
      ),
    ).toEqual([]);
  });

  test("the gateway writer asks for the schema; an error retries, a bad answer is nothing", async () => {
    const bodies: string[] = [];

    const writer = gatewayTaskWordsWriter({
      apiKey: "key",
      model: "anthropic/claude-haiku-5.5",
      fetchFn: async (_url, init) => {
        bodies.push(String(init.body));

        return Response.json({ choices: [{ message: { content: JSON.stringify(words) } }] });
      },
    });

    const input = { kind: { title: "Publish and approve policies", closesWhen: "" }, items: [] };

    expect(await Effect.runPromise(writer.write(input))).toEqual(words);
    expect(bodies[0]).toContain('"type":"json_schema"');

    const failing = gatewayTaskWordsWriter({
      apiKey: "key",
      model: "model",
      fetchFn: async () => new Response("", { status: 503 }),
    });

    expect(await Effect.runPromise(Effect.flip(failing.write(input)))).toBeInstanceOf(
      WordsUnavailable,
    );

    const garbled = gatewayTaskWordsWriter({
      apiKey: "key",
      model: "model",
      fetchFn: async () => Response.json({ choices: [{ message: { content: "no" } }] }),
    });

    expect(await Effect.runPromise(garbled.write(input))).toBeNull();
  });
});
