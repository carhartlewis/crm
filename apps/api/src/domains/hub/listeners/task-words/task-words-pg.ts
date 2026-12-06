import type { Db } from "@comp/core/db";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";

/** A task as `task-words` reads it: outside the transaction in `prepare`, inside in `apply`. */
export const readTask = (
  db: Pick<Db, "orm"> | Pick<DbTx, "orm">,
  workspaceId: string,
  taskId: string,
) =>
  storeCall("hub.taskWords.readTask", () =>
    db.orm.public.Task.where({ workspaceId, id: taskId }).first(),
  );
