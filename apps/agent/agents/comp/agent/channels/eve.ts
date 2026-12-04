import { localDev } from "eve/channels/auth";
import { type EveAuthFn, eveChannel } from "eve/channels/eve";
import { CHAT_FILE_BYTES, fetchChatFile } from "../lib/chat-files.ts";
import { compProxy } from "../../../../shared/comp-auth.ts";

const local = localDev();
const proxy = compProxy(process.env["AGENT_PROXY_SECRET"]);

/**
 * The Comp AI API's caller. On the same machine in `eve dev` it may also stub tools, so the evals
 * (which call as the API) can replace Comp AI's tools; a deployed agent never grants it.
 */
const proxyWithLocalStubs: EveAuthFn = async (request) => {
  const caller = await proxy(request);

  if (!caller) return null;

  return (await local(request)) ? { ...caller, allowToolStubs: true } : caller;
};

// Only the Comp AI API, which checks who may see each chat (ADR 0018); same-machine callers in
// `eve dev` only. Attached files arrive as URLs to Comp AI's storage, up to 30 MB.
export default eveChannel({
  auth: [proxyWithLocalStubs, local],
  uploadPolicy: { maxBytes: CHAT_FILE_BYTES },
  fetchFile: fetchChatFile,
});
