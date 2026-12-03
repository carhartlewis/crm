import { TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { RecordChip } from "@comp/ui/patterns/record-list";
import { createContext, Fragment, type ReactNode, use, useMemo } from "react";
import { contactName } from "@comp/core/records";
import type { Company } from "../../lib/companies.ts";
import type { Contact } from "../../lib/contacts.ts";
import { type MentionMatcher, mentionMatcher } from "../../lib/record-mentions.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { byId } from "./use-comp.ts";
import { CompanyCell, CompanyLogo, ContactAvatar } from "./record-visuals.tsx";

interface Mentions {
  readonly matcher: MentionMatcher;
  readonly companies: ReadonlyMap<string, Company>;
  readonly contacts: ReadonlyMap<string, Contact>;
  /** The record the text belongs to, if any: it never chips itself. */
  readonly self: string | undefined;
}

const MentionsContext = createContext<Mentions | null>(null);

const NO_CONTACTS: readonly Contact[] = [];

/** A contact's name as text would write it: first and last, since a first name alone is too common. */
const fullName = (contact: Contact) =>
  contact.first_name.trim() && contact.last_name?.trim() ? contactName(contact) : null;

function mentionable(companies: readonly Company[], contacts: readonly Contact[]) {
  const people = contacts.flatMap((contact) => {
    const name = fullName(contact);

    return name ? [{ id: contact.id, name, archived_at: contact.archived_at }] : [];
  });

  return [...companies, ...people];
}

/**
 * The synced companies and contacts whose names `MentionText` turns into chips below it. A sheet
 * or table that already reads them provides them once, so each piece of text only matches.
 */
export function RecordMentions({
  companies,
  contacts = NO_CONTACTS,
  self,
  children,
}: {
  companies: readonly Company[];
  contacts?: readonly Contact[];
  self?: string | undefined;
  children: ReactNode;
}) {
  const inherited = use(MentionsContext)?.self;

  const value = useMemo<Mentions>(
    () => ({
      matcher: mentionMatcher(mentionable(companies, contacts)),
      companies: byId(companies),
      contacts: byId(contacts),
      self: self ?? inherited,
    }),
    [companies, contacts, self, inherited],
  );

  return <MentionsContext value={value}>{children}</MentionsContext>;
}

/** A company named in text: its logo and name, opening its sheet. */
export function CompanyChip({ company, label }: { company: Company; label?: string }) {
  const openRecord = useOpenRecord();

  return (
    <RecordChip
      icon={<CompanyLogo company={company} size="xs" />}
      label={label ?? company.name}
      onOpen={() => void openRecord("company", company.id)}
    />
  );
}

/** A contact named in text: their photo or initials and name, opening their sheet. */
export function ContactChip({ contact, label }: { contact: Contact; label?: string }) {
  const openRecord = useOpenRecord();

  return (
    <RecordChip
      icon={<ContactAvatar contact={contact} size="xs" />}
      label={label ?? contactName(contact)}
      onOpen={() => void openRecord("contact", contact.id)}
    />
  );
}

/**
 * Text with every synced company and contact it names shown as its chip. Outside
 * `RecordMentions` it is the plain text. `skip` is a record never to chip, such as a table row's own.
 */
export function MentionText({ text, skip }: { text: string; skip?: string | undefined }) {
  const mentions = use(MentionsContext);

  if (!mentions) return text;

  let offset = 0;

  return mentions.matcher.parts(text, skip ?? mentions.self).map((part) => {
    const key = offset;
    const company = part.id ? mentions.companies.get(part.id) : undefined;
    const contact = part.id ? mentions.contacts.get(part.id) : undefined;

    offset += part.text.length;

    if (company) return <CompanyChip company={company} key={key} label={part.text} />;

    if (contact) return <ContactChip contact={contact} key={key} label={part.text} />;

    return <Fragment key={key}>{part.text}</Fragment>;
  });
}

/** A record's company in a table cell: its logo and name, opening its sheet over the row's. */
export function CompanyLinkCell({ company }: { company: Company | null | undefined }) {
  const openRecord = useOpenRecord();

  if (!company) return <CompanyCell company={null} />;

  return (
    <button
      className="flex max-w-full min-w-0 outline-none pointer-fine:hover:underline focus-visible:underline"
      onClick={() => void openRecord("company", company.id)}
      type="button"
    >
      <CompanyCell company={company} />
    </button>
  );
}

/** A table's free-text cell, with the records it names as chips (never `skip`). */
export function MentionCell({ text, skip }: { text: string | null; skip?: string | undefined }) {
  return (
    <TextCell renderText={(value) => <MentionText skip={skip} text={value} />}>{text}</TextCell>
  );
}
