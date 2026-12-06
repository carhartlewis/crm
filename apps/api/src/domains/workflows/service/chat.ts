import { NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { proxiedSession } from "../../chats/chats.ts";
import { accessOf, editorCallerOf, type WorkflowActor } from "../drafts/access.ts";
import type { EditorAgentService } from "../drafts/editor-agent-adapter.ts";
import type { WorkflowAdminStoreService } from "../workflow-admin-store.ts";

/** The member's editor chat beside a workflow (spec 6), and the browser's proxy to it. */
export function chatMethods(store: WorkflowAdminStoreService, agent: EditorAgentService) {
  /** The member's editor chat: its session (made on first open) and its saved events. */
  const chat = Effect.fn("Workflows.chat")(function* (actor: WorkflowActor, id: string) {
    const { workspaceId } = yield* accessOf(store, actor, id);
    const caller = yield* editorCallerOf(store, actor, workspaceId, id);
    let sessionId = yield* store.chatSession(id, actor.userId);

    if (!sessionId) {
      const started = yield* agent.startSession(caller, null);

      sessionId = yield* store.saveChatSession({
        id: createId(ID_PREFIXES.workflow_chat),
        workspaceId,
        workflowId: id,
        userId: actor.userId,
        sessionId: started,
      });
    }

    let session = sessionId;
    let history = yield* agent.readEvents(caller, session, 0);

    // The session ended (eve's idle timeout) or expired, and takes no more messages: the chat
    // moves to a new one, so the member can go on.
    if (history.ended) {
      const started = yield* agent.startSession(caller, null);

      session = yield* store.replaceChatSession(id, actor.userId, session, started);
      history = yield* agent.readEvents(caller, session, 0);
    }

    return {
      session: { sessionId: session, streamIndex: history.streamIndex },
      events: [...history.events],
    };
  }, dieOnStoreError);

  /**
   * The browser proxy: forwards `path` when the member may read the workflow and the path names
   * their own chat session (never session creation, end or reset). Not found otherwise.
   */
  const forward = Effect.fn("Workflows.forward")(function* (
    actor: WorkflowActor,
    id: string,
    path: string,
    request: Request,
  ) {
    const { workspaceId } = yield* accessOf(store, actor, id);
    const sessionId = yield* store.chatSession(id, actor.userId);

    if (!sessionId || proxiedSession(path) !== sessionId)
      return yield* new NotFound({ message: "Chat not found" });

    const caller = yield* editorCallerOf(store, actor, workspaceId, id);

    return yield* agent.forward(caller, path, request);
  }, dieOnStoreError);

  return { chat, forward };
}
