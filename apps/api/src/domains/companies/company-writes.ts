/** The company writes of `Companies`: create, update, remove, re-enrich and the shape check. */
import { Invalid, NoActiveWorkspace } from "@comp/core/api";
import { profileKeys } from "@comp/core/company-profile";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import {
  type Actor,
  archivedField,
  checkReferences,
  notFound,
  type PatchInput,
  splitPatch,
  toFields,
  writeIn,
} from "../records/record-writes.ts";
import { type RecordPatch, RecordStore, type RecordTx } from "../records/records-store.ts";
import {
  authorizeWorkspace,
  parseCompanyId,
  parseCompanyPatch,
  parseNewCompany,
} from "./companies-rules.ts";
import { CompanyEvents } from "./company-events.ts";
import { resolvePatchProfile } from "./company-profiles.ts";

export const makeCompanyWrites = Effect.gen(function* () {
  const store = yield* RecordStore;
  const events = yield* CompanyEvents;

  const workspaceFor = Effect.fn("Companies.workspaceFor")(function* (
    actor: Actor,
    requested: string | null,
  ) {
    const isMember =
      actor.activeWorkspaceId !== null && actor.activeWorkspaceId === requested
        ? yield* store.isMember(actor.activeWorkspaceId, actor.userId)
        : false;

    const workspace = authorizeWorkspace({
      activeWorkspaceId: actor.activeWorkspaceId,
      requested,
      isMember,
    });

    if (!workspace.ok) return yield* new NoActiveWorkspace({ message: workspace.message });

    return workspace.value;
  }, dieOnStoreError);

  const create = Effect.fn("Companies.create")(function* (
    actor: Actor,
    input: {
      id: string;
      name: string;
      domain: string | null;
      owner_id?: string | null | undefined;
    },
  ) {
    const parsed = parseNewCompany(input);

    if (!parsed.ok) return yield* new Invalid({ message: parsed.message });

    const ownerId = input.owner_id === undefined ? actor.userId : input.owner_id;
    const { id, name, domain } = parsed.value;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (yield* tx.exists("company", id)) {
          return yield* new Invalid({ message: "A company with this id already exists" });
        }

        yield* checkReferences(tx, workspaceId, { ownerId });

        yield* tx.insert("company", {
          id,
          workspaceId,
          name,
          domain,
          website: domain ? `https://${domain}` : null,
          ownerId,
        });
        yield* tx.event({
          type: "company.created",
          payload: {},
          workspaceId,
          subjectId: id,
          actorUserId: actor.userId,
        });
      }),
    );

    yield* events.created(actor, id);

    if (domain && actor.activeWorkspaceId) {
      yield* events.researched(actor.activeWorkspaceId, id);
      yield* events.domainChanged(actor.activeWorkspaceId, id, domain);
    }

    return { txid };
  }, dieOnStoreError);

  const update = Effect.fn("Companies.update")(function* (
    actor: Actor,
    id: string,
    input: PatchInput,
  ) {
    const parsedId = parseCompanyId(id);

    if (!parsedId.ok) return yield* notFound("Company");

    const companyId = parsedId.value;
    const { flag: archived, text } = splitPatch(input, "archived");
    const patch = parseCompanyPatch(text);

    if (!patch.ok) return yield* new Invalid({ message: patch.message });

    const domainChanged = patch.value["domain"] !== undefined;
    const now = yield* DateTime.nowAsDate;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        const profileChanged = profileKeys.some((key) => key in patch.value);

        if (profileChanged) yield* tx.lock(`company-fields:${workspaceId}`);
        const current = yield* tx.get("company", workspaceId, companyId);

        if (!current) return yield* notFound("Company");

        const normalized = { ...patch.value };

        if (profileChanged) yield* resolvePatchProfile(tx, workspaceId, current, normalized);

        const primary = patch.value["primary_contact_id"];

        yield* checkReferences(tx, workspaceId, {
          ownerId: patch.value["owner_id"],
          contactId: primary,
        });

        if (primary) {
          const contact = yield* tx.get("contact", workspaceId, primary);

          if (contact?.["companyId"] !== companyId) {
            return yield* new Invalid({ message: "The primary contact must work at this company" });
          }
        }

        const sameDomain = current["domain"] === patch.value["domain"];

        const changes: RecordPatch = {
          ...toFields(normalized),
          ...archivedField(archived, now),
        };

        // A new domain needs a new logo; the old one would show the wrong company.
        if (domainChanged && !sameDomain) {
          changes["iconUrl"] = null;
          changes["logoUrl"] = null;
        }

        yield* tx.update("company", workspaceId, companyId, changes);
      }),
    );

    const domain = patch.value["domain"];

    if (domainChanged && actor.activeWorkspaceId) {
      if (domain) yield* events.researched(actor.activeWorkspaceId, companyId);

      yield* events.domainChanged(actor.activeWorkspaceId, companyId, domain ?? null);
    }

    return { txid };
  }, dieOnStoreError);

  const remove = Effect.fn("Companies.remove")(function* (actor: Actor, id: string) {
    const parsedId = parseCompanyId(id);

    if (!parsedId.ok) return yield* notFound("Company");

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.remove("company", workspaceId, parsedId.value))) {
          return yield* notFound("Company");
        }
      }),
    );

    if (actor.activeWorkspaceId) yield* events.removed(actor.activeWorkspaceId, parsedId.value);

    return { txid };
  }, dieOnStoreError);

  const enrich = Effect.fn("Companies.enrich")(function* (actor: Actor, id: string) {
    const parsedId = parseCompanyId(id);

    if (!parsedId.ok) return yield* notFound("Company");

    // The company's domain, after the same workspace check as a write.
    const { result } = yield* store.transact(
      Effect.fnUntraced(function* (tx: RecordTx) {
        const workspaceId = actor.activeWorkspaceId;

        if (!workspaceId || !(yield* tx.isMember(workspaceId, actor.userId))) {
          return { member: false } as const;
        }

        const row = yield* tx.get("company", workspaceId, parsedId.value);
        const domain = row?.["domain"];

        return {
          member: true,
          found: row !== null,
          domain: domain === undefined || domain === null ? null : String(domain),
        } as const;
      }),
    );

    if (!result.member) {
      return yield* new NoActiveWorkspace({ message: "You are not a member of this workspace" });
    }

    if (!result.found) return yield* notFound("Company");

    if (!result.domain || !actor.activeWorkspaceId) return { queued: false };

    yield* events.researched(actor.activeWorkspaceId, parsedId.value);
    yield* events.domainChanged(actor.activeWorkspaceId, parsedId.value, result.domain);

    return { queued: true };
  }, dieOnStoreError);

  return { workspaceFor, create, update, remove, enrich };
});
