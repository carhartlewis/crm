import { Schema } from "effect";
import { StoredFolders, StoredPinned, StoredRecent } from "../chat/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { TxId } from "./record-endpoints.ts";
import { ChatErrors } from "./chat-errors.ts";
import { Authentication } from "./authentication.ts";

/** The caller's whole sidebar row: pins, folders and the Recents order (`@comp/core/chat`). */
export const SaveSidebar = Schema.Struct({
  /** Made in the browser on the first save: `createId("sbr")`. */
  id: Schema.String,
  pinned: StoredPinned,
  folders: StoredFolders,
  /** Absent from older clients: the saved order stays as it was. */
  recentOrder: Schema.optional(StoredRecent),
});

export class SidebarApi extends HttpApiGroup.make("sidebar")
  .add(HttpApiEndpoint.put("save", "/", { payload: SaveSidebar, success: TxId, error: ChatErrors }))
  .middleware(Authentication)
  .prefix("/sidebar") {}
