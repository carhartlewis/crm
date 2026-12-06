/**
 * Files attached to a chat (`ChatFiles`, `@comp/core/storage`), each call one named effect. Object
 * storage failing is an outage: a `StoreError`, which the service method makes a defect.
 */
import type { ChatFiles } from "@comp/core/storage";
import { storeCall } from "../../platform/failures.ts";

export const chatFilesCalls = (files: ChatFiles) => ({
  start: (chatId: string, filename: string, size: number) =>
    storeCall("chatFiles.start", () => files.start(chatId, filename, size)),
  store: (chatId: string, filename: string, bytes: Uint8Array) =>
    storeCall("chatFiles.store", () => files.store(chatId, filename, bytes)),
  confirm: (chatId: string, filename: string, url: string) =>
    storeCall("chatFiles.confirm", () => files.confirm(chatId, filename, url)),
});
