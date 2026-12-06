import { Invalid, type MailDraftSave, NotFound } from "@comp/core/api";
import { normaliseAddress } from "@comp/core/email";
import { createId, ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import { type DraftView, MailStore, type MailStoreService } from "./mail-store.ts";

type DraftInput = typeof MailDraftSave.Type;

export interface MailDraftsService {
  /** A reply draft to the conversation's latest message in the caller's mailbox. */
  readonly reply: (
    caller: AgentCaller,
    activityId: string,
  ) => Effect.Effect<{ id: string }, NotFound | StoreError>;
  readonly get: (
    caller: AgentCaller,
    id: string,
  ) => Effect.Effect<DraftView, NotFound | StoreError>;
  readonly save: (
    caller: AgentCaller,
    id: string,
    input: DraftInput,
  ) => Effect.Effect<{ id: string; revision: string }, Invalid | StoreError>;
}

/** Checks a draft and saves it as the caller; `Invalid` when it changed meanwhile. */
export const saveDraft = Effect.fnUntraced(function* (
  store: Pick<MailStoreService, "saveDraft">,
  caller: AgentCaller,
  id: string,
  input: DraftInput,
) {
  if (!isRecordId(ID_PREFIXES.outbound_email, id)) {
    return yield* new Invalid({ message: "Invalid draft ID." });
  }

  const to = input.to.map(normaliseAddress);
  const cc = (input.cc ?? []).map(normaliseAddress);

  if (to.includes(null) || cc.includes(null)) {
    return yield* new Invalid({ message: "Use a valid email address for each recipient." });
  }

  if (/[\r\n]/.test(input.subject)) {
    return yield* new Invalid({ message: "Use one line for the subject." });
  }

  const revision = yield* store.saveDraft(caller, id, {
    to: to.flatMap((address) => (address === null ? [] : [address])),
    cc: cc.flatMap((address) => (address === null ? [] : [address])),
    subject: input.subject,
    text: input.text,
    replyToId: input.replyToId ?? null,
    recordKind: input.record?.kind ?? null,
    recordId: input.record?.id ?? null,
    expectedRevision: input.expectedRevision ?? null,
  });

  if (revision === null) {
    return yield* new Invalid({
      message: "This draft changed or is no longer available. Reopen it to see the latest version.",
    });
  }

  return { id, revision };
});

export class MailDrafts extends Context.Service<MailDrafts, MailDraftsService>()(
  "@comp/api/mail/MailDrafts",
) {
  /** Needs `MailStore`. */
  static readonly layer = Layer.effect(
    MailDrafts,
    Effect.gen(function* () {
      const store = yield* MailStore;

      const reply = Effect.fn("MailDrafts.reply")(function* (
        caller: AgentCaller,
        activityId: string,
      ) {
        const id = createId(ID_PREFIXES.outbound_email);

        if (!(yield* store.replyDraft(caller, id, activityId))) {
          return yield* new NotFound({
            message: "This conversation is unavailable in your Google Mail account.",
          });
        }

        return { id };
      });

      const get = Effect.fn("MailDrafts.get")(function* (caller: AgentCaller, id: string) {
        const draft = yield* store.draft(caller, id);

        if (!draft) return yield* new NotFound({ message: "Draft not found." });

        return draft;
      });

      const save = Effect.fn("MailDrafts.save")(function* (
        caller: AgentCaller,
        id: string,
        input: DraftInput,
      ) {
        return yield* saveDraft(store, caller, id, input);
      });

      return MailDrafts.of({ reply, get, save });
    }),
  );
}
