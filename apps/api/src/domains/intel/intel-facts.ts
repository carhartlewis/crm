/**
 * Contact facts (ADR 0025, 0027): the agent records what it found, and the shared fact rules
 * (`factOutcome`) decide whether it fills the contact, waits for a member or is not stored.
 */
import { Invalid, NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import {
  bandFor,
  type ContactFactField,
  emailFactScore,
  type FactDecision,
  type FactOutcome,
  factOutcome,
  isContactFactId,
  isContactId,
  isFactBand,
  isFactDecision,
  needsJudgement,
  type PhoneStatus,
  phoneFactScore,
  sameFactValue,
} from "@comp/core/records";
import { DateTime, Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { FactSourcesService, IntelActor } from "./fact-sources-adapter.ts";
import { type CheckedFact, checkFact, type FactInput } from "./intel-rules.ts";
import type { ContactExtras, IntelStoreService, IntelTx } from "./intel-store.ts";
import { type IntelFailure, writeIn } from "./intel-writes.ts";

export interface RecordedFact {
  /** The stored fact, or null when it was not stored (`kept` or `too_unsure`). */
  readonly id: string | null;
  readonly outcome: FactOutcome;
  readonly txid: number | null;
}

/** A fact as one write stored it. */
interface Stored {
  readonly id: string | null;
  readonly outcome: FactOutcome;
}

const notStored = (outcome: FactOutcome): RecordedFact => ({ id: null, outcome, txid: null });

/** The contact's value now, and whether the agent wrote it. */
const situation = Effect.fnUntraced(function* (
  tx: IntelTx,
  workspaceId: string,
  contactId: string,
  field: ContactFactField,
) {
  const current = yield* tx.contactValue(workspaceId, contactId, field);
  const applied = yield* tx.factValues(workspaceId, contactId, field, "applied");

  // A person added from a people search came with a directory row's values, not a member's:
  // research may replace them like its own (ADR 0027).
  const searched = (yield* tx.contactSource(workspaceId, contactId)) === "search";

  // A stored photo's URL is ours, not the source's: any applied photo means the agent's.
  const agentOwned =
    current !== null &&
    (searched ||
      (field === "image_url"
        ? applied.length > 0
        : applied.some((earlier) => sameFactValue(earlier, current))));

  return { current, agentOwned };
});

/** The fact writes over a store and the sources a fact is checked against. */
export function factWrites(store: IntelStoreService, sources: FactSourcesService) {
  /** Records the fact once its score is known: for an email or phone, from its check. */
  const recordScored = Effect.fnUntraced(function* (
    actor: IntelActor,
    contactId: string,
    fact: CheckedFact,
    input: FactInput,
    score: number,
    extra: ContactExtras,
  ) {
    const { field, value } = fact;
    const band = input.band && isFactBand(input.band) ? input.band : bandFor(score);

    const seen = yield* writeIn(store, actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        if (!(yield* tx.record("contact", workspaceId, contactId))) {
          return yield* new NotFound({ message: "Contact not found" });
        }

        return yield* situation(tx, workspaceId, contactId, field);
      }),
    );

    const facts = { score, value, current: seen.current, agentOwned: seen.agentOwned };

    // Jev runs between two transactions, so no transaction waits on the network. Two photo URLs
    // say nothing Jev could read.
    const judgement =
      needsJudgement(facts) && sources.judge && field !== "image_url"
        ? yield* sources.judge({
            field,
            current: seen.current ?? "",
            proposed: value,
            evidence: fact.evidence,
          })
        : undefined;

    const decided = factOutcome(judgement ? { ...facts, judgement } : facts);

    // A member's own photo stays: accepting a photo would store context.dev's URL, a hotlink.
    const outcome = field === "image_url" && decided === "proposed" ? "kept" : decided;

    if (outcome === "kept" || outcome === "too_unsure") return notStored(outcome);

    // A photo is copied before the write; one that won't copy is not recorded.
    const columnValue =
      field === "image_url" && outcome === "applied"
        ? sources.photos
          ? yield* sources.photos(contactId, value)
          : null
        : value;

    if (columnValue === null) return notStored("kept");

    const id = createId(ID_PREFIXES.contact_fact);

    const recorded: RecordedFact = yield* writeIn(store, actor, (workspaceId, tx) =>
      Effect.gen(function* (): Effect.fn.Return<Stored, IntelFailure | StoreError> {
        const latest = yield* situation(tx, workspaceId, contactId, field);

        // A member who typed a value meanwhile gets the question instead.
        const changed = latest.current !== facts.current;

        const status: FactOutcome =
          outcome === "applied" && changed && !latest.agentOwned ? "proposed" : outcome;

        if (status === "proposed" && field === "image_url") {
          return { id: null, outcome: "kept" };
        }

        // A field has one or two open proposals.
        for (const olderId of yield* tx.factIds(workspaceId, contactId, field, "proposed")) {
          yield* tx.updateFact(workspaceId, olderId, { status: "superseded" });
        }

        yield* tx.insertFact({
          id,
          workspaceId,
          contactId,
          field,
          value,
          score,
          band,
          evidence: [...fact.evidence],
          sourceUrl: fact.sourceUrl,
          status,
        });

        if (status === "applied") {
          yield* tx.setContactValue(workspaceId, contactId, field, columnValue, extra);
        }

        return { id, outcome: status };
      }),
    );

    return recorded;
  });

  const recordFact = Effect.fnUntraced(function* (actor: IntelActor, input: FactInput) {
    if (!isContactId(input.contactId)) {
      return yield* new NotFound({ message: "Contact not found" });
    }

    const fact = checkFact(input);

    if (!fact.ok) return yield* new Invalid({ message: fact.message });

    const contactId = input.contactId;
    const checks = sources.checks;

    // An email or phone fact is scored by its check, not by the agent's confidence.
    if (fact.field === "email" && checks) {
      const status = yield* checks.email(actor, fact.value);
      const score = emailFactScore(status);

      if (score === null) {
        return yield* new Invalid({ message: "That address bounces; it was not saved" });
      }

      return yield* recordScored(actor, contactId, fact, input, score, {
        emailStatus: status,
        emailVerifiedAt: yield* DateTime.nowAsDate,
      });
    }

    if (fact.field === "phone" && checks) {
      const status: PhoneStatus = (yield* checks.phone(fact.value)) ?? "unchecked";
      const score = phoneFactScore(status);

      if (score === null) {
        return yield* new Invalid({ message: "That line is dead; it was not saved" });
      }

      return yield* recordScored(actor, contactId, fact, input, score, {
        phoneStatus: status,
        phoneType: fact.phoneType,
      });
    }

    return yield* recordScored(actor, contactId, fact, input, input.score, {});
  });

  const decideFact = Effect.fnUntraced(function* (actor: IntelActor, id: string, status: string) {
    if (!isContactFactId(id)) return yield* new NotFound({ message: "Suggestion not found" });

    if (!isFactDecision(status)) {
      return yield* new Invalid({ message: "Apply or dismiss the suggestion" });
    }

    const decision: FactDecision = status;
    const decidedAt = yield* DateTime.nowAsDate;

    return yield* writeIn(store, actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        const fact = yield* tx.fact(workspaceId, id);

        if (!fact) return yield* new NotFound({ message: "Suggestion not found" });

        if (fact.status !== "proposed") {
          return yield* new Invalid({ message: "This suggestion was already decided" });
        }

        yield* tx.updateFact(workspaceId, id, {
          status: decision,
          decidedById: actor.userId,
          decidedAt,
        });

        return {};
      }),
    );
  });

  return { recordFact, decideFact };
}
