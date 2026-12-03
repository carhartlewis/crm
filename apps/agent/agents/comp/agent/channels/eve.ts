import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { CHAT_FILE_BYTES, fetchChatFile } from "../lib/chat-files.ts";
import { compProxy } from "../../../../shared/comp-auth.ts";

// Only the Comp AI API, which checks who may see each chat (ADR 0018); same-machine callers in
// `eve dev` only. Attached files arrive as URLs to Comp AI's storage, up to 30 MB.
export default eveChannel({
  auth: [compProxy(process.env["AGENT_PROXY_SECRET"]), localDev()],
  uploadPolicy: { maxBytes: CHAT_FILE_BYTES },
  fetchFile: fetchChatFile,
});
