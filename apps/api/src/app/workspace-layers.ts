import { Layer } from "effect";
import { ChatAgent } from "../domains/chats/chat-agent.ts";
import { ChatsJev } from "../domains/chats/chats-jev.ts";
import { ChatsStore } from "../domains/chats/chats-store.ts";
import { Chats } from "../domains/chats/chats.ts";
import { Companies } from "../domains/companies/companies.ts";
import { CompanyEvents } from "../domains/companies/company-events.ts";
import { CompanyLogos } from "../domains/companies/company-logos.ts";
import { EnrichmentStore } from "../domains/enrichment/enrichment-store.ts";
import { Enrichment } from "../domains/enrichment/enrichment.ts";
import { TregClient } from "../domains/enrichment/treg-adapter.ts";
import { FieldStore } from "../domains/fields/fields-store.ts";
import { Fields } from "../domains/fields/fields.ts";
import { FactSources } from "../domains/intel/fact-sources-adapter.ts";
import { IntelStore } from "../domains/intel/intel-store.ts";
import { Intel } from "../domains/intel/intel.ts";
import { MailAccess } from "../domains/mail/mail-access-adapter.ts";
import { MailBodies } from "../domains/mail/mail-bodies-adapter.ts";
import { MailDrafts } from "../domains/mail/mail-drafts.ts";
import { MailMessages } from "../domains/mail/mail-messages.ts";
import { MailSender } from "../domains/mail/mail-send.ts";
import { MailStore } from "../domains/mail/mail-store.ts";
import { DealBases } from "../domains/money/deal-bases.ts";
import { MoneyStore } from "../domains/money/money-store.ts";
import { Money } from "../domains/money/money.ts";
import { RatesSource } from "../domains/money/rates-source.ts";
import { RecordEvents } from "../domains/records/record-events.ts";
import { RecordStore } from "../domains/records/records-store.ts";
import { Records } from "../domains/records/records.ts";
import { SavedViewStore } from "../domains/saved-views/saved-views-store.ts";
import { SavedViews } from "../domains/saved-views/saved-views.ts";
import { SkillsSh } from "../domains/skills/skills-sh.ts";
import { SkillsStore } from "../domains/skills/skills-store.ts";
import { Skills } from "../domains/skills/skills.ts";
import { TrackingStore } from "../domains/tracking/tracking-store.ts";
import { Tracking } from "../domains/tracking/tracking.ts";
import { UsageStore } from "../domains/usage/usage-store.ts";
import { Usage } from "../domains/usage/usage.ts";

/**
 * Records and companies over one record store. Money stays exposed (the exchange-rate routes);
 * its rates refresh loop, the company logo backfill and the profile normalisation run in scope.
 */
export const RecordsLayer = Layer.mergeAll(Records.layer, Companies.layer).pipe(
  Layer.provide(CompanyEvents.layer),
  Layer.provide([CompanyLogos.layer, RecordEvents.layer, DealBases.layer]),
  Layer.provide(RecordStore.layer),
  Layer.provideMerge(Money.layer),
  Layer.provide([MoneyStore.layer, RatesSource.layer]),
);

/** Fields, saved views, usage and tracking: one service over one store each. */
export const WorkspaceDataLayer = Layer.mergeAll(
  Fields.layer.pipe(Layer.provide(FieldStore.layer)),
  SavedViews.layer.pipe(Layer.provide(SavedViewStore.layer)),
  Usage.layer.pipe(Layer.provide(UsageStore.layer)),
  Tracking.layer.pipe(Layer.provide(TrackingStore.layer)),
);

/** The chat agent's sessions and the skills catalogue. */
export const ChatsLayer = Layer.mergeAll(
  Chats.layer.pipe(Layer.provide([ChatsStore.layer, ChatAgent.layer, ChatsJev.layer])),
  Skills.layer.pipe(Layer.provide([SkillsStore.layer, SkillsSh.layer])),
);

/** Facts the agent proposes (ADR 0024), judged and checked with treg enrichment (ADR 0027). */
export const IntelLayer = Intel.layer.pipe(
  Layer.provide([IntelStore.layer, FactSources.layer]),
  Layer.provide(Enrichment.layer),
  Layer.provide([EnrichmentStore.layer, TregClient.layer]),
);

/** Mail reading, drafts and sending over the mail store, S3 bodies and Google access. */
export const MailLayer = Layer.mergeAll(
  MailMessages.layer,
  MailDrafts.layer,
  MailSender.layer,
).pipe(Layer.provide([MailStore.layer, MailBodies.layer, MailAccess.layer]));

/** The CRM domains. Need the shared and platform layers. */
export const WorkspaceLayer = Layer.mergeAll(
  RecordsLayer,
  WorkspaceDataLayer,
  ChatsLayer,
  IntelLayer,
  MailLayer,
);
