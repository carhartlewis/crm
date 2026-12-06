import { Invalid, NotFound } from "@comp/core/api";
import { isContactId, optionalProse, optionalUrl } from "@comp/core/records";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { FactSources, type IntelActor } from "./fact-sources-adapter.ts";
import { factWrites, type RecordedFact } from "./intel-facts.ts";
import {
  activityInput,
  type ActivityRefs,
  type BriefInput,
  briefSections,
  type EmailInput,
  emailMeta,
  type FactInput,
  type MeetingInput,
  meetingMeta,
  text,
} from "./intel-rules.ts";
import { IntelStore, type LoggedActivity, type SyncKey } from "./intel-store.ts";
import { type IntelFailure, upsertActivityInTx, writeIn } from "./intel-writes.ts";

/**
 * What the agent learns about records (ADR 0024), stored as it writes it through `comp__` tools:
 * enrichment state, contact facts, contact briefs, and email and meeting activity from the
 * member's connected apps. It checks membership, references and shapes, and keeps every write in
 * one transaction with its txid. The agent judges what is true; the shared fact rules
 * (`factOutcome`, ADR 0025) decide whether a fact fills the contact or waits for a member.
 */

export type { BriefInput, EmailInput, FactInput, IntelActor, MeetingInput, RecordedFact };

export type { FactJudge } from "./fact-sources-adapter.ts";

type Write<A> = Effect.Effect<A & { readonly txid: number }, IntelFailure>;

export interface IntelService {
  /**
   * Records a fact the agent found. It fills the contact at once unless it would replace a
   * member's own value; older proposals for the same field are superseded.
   */
  readonly recordFact: (
    actor: IntelActor,
    input: FactInput,
  ) => Effect.Effect<RecordedFact, IntelFailure>;
  /** A member applies or dismisses a proposed fact. */
  readonly decideFact: (actor: IntelActor, id: string, status: string) => Write<object>;
  readonly writeBrief: (actor: IntelActor, input: BriefInput) => Write<object>;
  /** Upserts one email activity per thread. */
  readonly logEmail: (
    actor: IntelActor,
    input: EmailInput,
  ) => Write<{ id: string; created: boolean }>;
  /** Upserts one meeting activity per calendar event. */
  readonly logMeeting: (
    actor: IntelActor,
    input: MeetingInput,
  ) => Write<{ id: string; created: boolean }>;
}

export class Intel extends Context.Service<Intel, IntelService>()("@comp/api/intel/Intel") {
  /** Needs `IntelStore` and `FactSources`: their layers in the app, memory ones in tests. */
  static readonly layer = Layer.effect(
    Intel,
    Effect.gen(function* () {
      const store = yield* IntelStore;
      const facts = factWrites(store, yield* FactSources);

      const upsertActivity = (
        actor: IntelActor,
        key: SyncKey,
        keyValue: string,
        activity: Omit<LoggedActivity, "companyId" | "contactId" | "dealId">,
        refs: ActivityRefs,
      ) =>
        writeIn(store, actor, (workspaceId, tx) =>
          upsertActivityInTx(tx, workspaceId, actor.userId, key, keyValue, activity, refs),
        );

      const recordFact = Effect.fn("Intel.recordFact")(function* (
        actor: IntelActor,
        input: FactInput,
      ) {
        return yield* facts.recordFact(actor, input);
      }, dieOnStoreError);

      const decideFact = Effect.fn("Intel.decideFact")(function* (
        actor: IntelActor,
        id: string,
        status: string,
      ) {
        return yield* facts.decideFact(actor, id, status);
      }, dieOnStoreError);

      const writeBrief = Effect.fn("Intel.writeBrief")(function* (
        actor: IntelActor,
        input: BriefInput,
      ) {
        if (!isContactId(input.contactId)) {
          return yield* new NotFound({ message: "Contact not found" });
        }

        const narrative = optionalProse(input.narrative, 4000);

        if (!narrative.ok) return yield* new Invalid({ message: narrative.message });

        if (!narrative.value) return yield* new Invalid({ message: "Write the brief" });

        const source = optionalUrl(input.sourceUrl ?? null);

        if (!source.ok) return yield* new Invalid({ message: source.message });

        const refreshedAt = yield* DateTime.nowAsDate;

        return yield* writeIn(store, actor, (workspaceId, tx) =>
          Effect.gen(function* () {
            if (!(yield* tx.record("contact", workspaceId, input.contactId))) {
              return yield* new NotFound({ message: "Contact not found" });
            }

            yield* tx.putBrief({
              contactId: input.contactId,
              workspaceId,
              narrative: narrative.value ?? "",
              sections: briefSections(input.sections),
              sourceUrl: source.value,
              refreshedAt,
            });

            return {};
          }),
        );
      }, dieOnStoreError);

      const logEmail = Effect.fn("Intel.logEmail")(function* (
        actor: IntelActor,
        input: EmailInput,
      ) {
        const threadId = text(input.threadId, 300);

        if (!threadId.ok || !threadId.value) {
          return yield* new Invalid({ message: "Give the thread id" });
        }

        const checked = activityInput(input);

        if (!checked.ok) return yield* new Invalid({ message: checked.message });

        return yield* upsertActivity(
          actor,
          "emailThreadId",
          threadId.value,
          {
            type: "email",
            source: "email",
            subject: checked.subject,
            body: checked.body,
            occurredAt: checked.occurredAt,
            externalUrl: checked.externalUrl,
            meta: emailMeta(input),
          },
          checked.refs,
        );
      }, dieOnStoreError);

      const logMeeting = Effect.fn("Intel.logMeeting")(function* (
        actor: IntelActor,
        input: MeetingInput,
      ) {
        const eventId = text(input.eventId, 300);

        if (!eventId.ok || !eventId.value) {
          return yield* new Invalid({ message: "Give the event id" });
        }

        const checked = activityInput(input);

        if (!checked.ok) return yield* new Invalid({ message: checked.message });

        return yield* upsertActivity(
          actor,
          "calendarEventId",
          eventId.value,
          {
            type: "meeting",
            source: "calendar",
            subject: checked.subject,
            body: checked.body,
            occurredAt: checked.occurredAt,
            externalUrl: checked.externalUrl,
            meta: meetingMeta(input),
          },
          checked.refs,
        );
      }, dieOnStoreError);

      return Intel.of({ recordFact, decideFact, writeBrief, logEmail, logMeeting });
    }),
  );
}
