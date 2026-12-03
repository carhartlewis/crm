import { describe, expect, test } from "bun:test";
import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import {
  awaitRunRow,
  awaitTxid,
  newWorkflowId,
  type RunWaiter,
  type TxidWaiter,
} from "./synced-workflows.ts";

/** A collection that records what a write waited for. */
function txidCollection() {
  const calls: string[] = [];

  const collection: TxidWaiter = {
    preload: async () => {
      calls.push("preload");
    },
    utils: {
      awaitTxId: async (txid) => {
        calls.push(`txid:${txid}`);

        return true;
      },
    },
  };

  return { collection, calls };
}

type Message = Parameters<Parameters<RunWaiter["utils"]["awaitMatch"]>[0]>[0];

/** A runs collection with some rows now and change messages that arrive later. */
function runsCollection(rows: Record<string, string>, arriving: readonly Message[] = []) {
  let matched: Message | undefined;
  let waited = false;

  const collection: RunWaiter = {
    preload: async () => undefined,
    get: (id) => (rows[id] === undefined ? undefined : { status: rows[id] }),
    utils: {
      awaitMatch: async (match) => {
        waited = true;
        matched = arriving.find(match);

        if (!matched) throw new Error("Timed out");

        return true;
      },
    },
  };

  return { collection, waited: () => waited, matched: () => matched };
}

const change = (value: { readonly id: string; readonly status: string }): Message => ({
  headers: { operation: "insert" },
  value,
});

describe("waiting for a workflow write to sync", () => {
  test("starts the sync, then waits for the txid", async () => {
    const { collection, calls } = txidCollection();

    await awaitTxid(collection, 42);

    expect(calls).toEqual(["preload", "txid:42"]);
  });

  test("refuses an answer with no txid instead of waiting for nothing", async () => {
    const { collection } = txidCollection();

    await expect(awaitTxid(collection, Number.NaN)).rejects.toThrow("no transaction id");
  });
});

describe("waiting for a run to sync", () => {
  test("a run already in the collection needs no wait", async () => {
    const runs = runsCollection({ wfr_1: "queued" });

    await awaitRunRow(runs.collection, "wfr_1");

    expect(runs.waited()).toBe(false);
  });

  test("waits for the run's own row", async () => {
    const runs = runsCollection({}, [
      change({ id: "wfr_other", status: "queued" }),
      change({ id: "wfr_1", status: "queued" }),
    ]);

    await awaitRunRow(runs.collection, "wfr_1");

    expect(runs.matched()?.value).toEqual({ id: "wfr_1", status: "queued" });
  });

  test("with a status, waits until the row shows it", async () => {
    const runs = runsCollection({ wfr_1: "running" }, [
      change({ id: "wfr_1", status: "running" }),
      change({ id: "wfr_1", status: "canceled" }),
    ]);

    await awaitRunRow(runs.collection, "wfr_1", (status) => status === "canceled");

    expect(runs.matched()?.value).toEqual({ id: "wfr_1", status: "canceled" });
  });

  test("a run that is slow to sync never fails the action", async () => {
    const runs = runsCollection({});

    await expect(awaitRunRow(runs.collection, "wfr_1")).resolves.toBeUndefined();
  });
});

describe("newWorkflowId", () => {
  test("makes a workflow record id the create can reuse on a retry", () => {
    const id = newWorkflowId();

    expect(isRecordId(ID_PREFIXES.workflow, id)).toBe(true);
    expect(newWorkflowId()).not.toBe(id);
  });
});
