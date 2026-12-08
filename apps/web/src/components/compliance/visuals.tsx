import checkmarkOutline16 from "@carbon/icons/es/checkmark--outline/16.js";
import circleDash16 from "@carbon/icons/es/circle-dash/16.js";
import incomplete16 from "@carbon/icons/es/incomplete/16.js";
import subtractAlt16 from "@carbon/icons/es/subtract--alt/16.js";
import taskComplete16 from "@carbon/icons/es/task--complete/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import {
  CONTROL_STATES,
  type ControlState as ControlStateValue,
  isOneOf,
} from "@comp/core/compliance";
import { EntityLogo } from "@comp/ui/components/entity-logo";
import { carbonIcon } from "@comp/ui/components/icon";
import { EmptyCellDash } from "@comp/ui/patterns/empty-cell";
import { RecordChip } from "@comp/ui/patterns/record-list";
import type { ReactNode } from "react";
import { CONTROL_STATE_LABELS, labelOf } from "../../lib/compliance/labels.ts";
import { personImage } from "../../lib/compliance/person-image.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { type LinkedRecord, type RecordMark, titleParts } from "../../lib/compliance/marks.ts";
import { useOpenRecord } from "../../lib/records.ts";
import type { Member } from "./use-compliance.ts";

/** The one size for every mark in a row: table cells, sheet fields, pickers. */
export const MARK_SIZE = "sm";

/**
 * A control's state as an icon and a word, never a hue (spec 4.9): Passing, Failing, Incomplete,
 * Accepted, Not applicable.
 */
const STATE_ICONS = {
  passing: { Icon: carbonIcon(checkmarkOutline16) },
  failing: { Icon: carbonIcon(warning16) },
  incomplete: { Icon: carbonIcon(incomplete16) },
  accepted: { Icon: carbonIcon(taskComplete16) },
  not_applicable: { Icon: carbonIcon(subtractAlt16) },
} as const satisfies Record<ControlStateValue, { Icon: ReturnType<typeof carbonIcon> }>;

const UNKNOWN_STATE = { Icon: carbonIcon(circleDash16) };

export function ControlState({ state }: { state: string }) {
  const { Icon } = isOneOf(CONTROL_STATES, state) ? STATE_ICONS[state] : UNKNOWN_STATE;

  return (
    <span
      className="flex min-w-0 items-center gap-1.5 data-[state=not_applicable]:text-muted-foreground"
      data-state={state}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{labelOf(CONTROL_STATE_LABELS, state)}</span>
    </span>
  );
}

/** A word for a fixed value, muted when it needs nothing ("Done", "Archived"). */
export function Word({ children, muted = false }: { children: string | null; muted?: boolean }) {
  if (!children) return <EmptyCellDash />;

  return (
    <span
      className="block min-w-0 truncate data-[muted]:text-muted-foreground"
      data-muted={muted || undefined}
    >
      {children}
    </span>
  );
}

/** A workspace member's picture, or their initials. */
export function MemberAvatar({
  member,
  size = MARK_SIZE,
}: {
  member: Member;
  size?: "xs" | "sm" | "lg";
}) {
  return <EntityLogo kind="person" name={member.name} size={size} src={member.image} />;
}

/**
 * A person's picture, or their initials. A person who is a member shows their member account's
 * picture (`personImage`), as `MemberAvatar` does; `memberOf` comes from `useMembers`.
 */
export function PersonMark({
  person,
  memberOf,
  size = MARK_SIZE,
}: {
  person: { readonly name: string; readonly user_id: string | null };
  memberOf: (id: string | null) => Member | null;
  size?: "xs" | "sm" | "lg";
}) {
  return (
    <EntityLogo kind="person" name={person.name} size={size} src={personImage(person, memberOf)} />
  );
}

/**
 * A person's avatar or a vendor's logo, as its table row shows it. A person's mark carries the
 * picture `personImage` resolved for it (`imageOf` from `useMemberDirectory`, which `useMembers`
 * and ⌘K share), as `PersonMark` shows it.
 */
export function RecordMarkView({
  mark,
  size = MARK_SIZE,
}: {
  mark: RecordMark;
  size?: "xs" | "sm" | "lg";
}) {
  return mark.kind === "person" ? (
    <EntityLogo kind="person" name={mark.name} size={size} src={mark.image} />
  ) : (
    <VendorLogo size={size} vendor={mark} />
  );
}

/**
 * A title that names a linked record, such as a hub task's "Run a background check for Ada
 * Lovelace": the name shows as the record's chip, with its avatar or logo, and the rest as text.
 * `text` renders each run, such as ⌘K's match highlight from its share of `ranges`. With
 * `onOpen`, a chip opens its record; without it the chip is content, for a row that is itself the
 * action (⌘K).
 */
export function LinkedTitle({
  title,
  links,
  ranges = null,
  text = plainRun,
  onOpen,
}: {
  title: string;
  links: readonly LinkedRecord[];
  ranges?: readonly number[] | null;
  text?: (run: string, ranges: readonly number[] | null) => ReactNode;
  onOpen?: (link: LinkedRecord) => void;
}) {
  return titleParts(title, links, ranges).map((part) => {
    const { link } = part;

    return link ? (
      <RecordChip
        icon={<RecordMarkView mark={link.mark} size="xs" />}
        key={part.start}
        label={text(part.text, part.ranges)}
        onOpen={onOpen ? () => onOpen(link) : undefined}
      />
    ) : (
      <span key={part.start}>{text(part.text, part.ranges)}</span>
    );
  });
}

const plainRun = (run: string) => run;

/** A logo (or avatar) and a name on one line that truncates. */
export function NameWithMark({
  mark,
  name,
  strong = false,
}: {
  mark: ReactNode;
  name: string;
  strong?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex shrink-0">{mark}</span>
      <span
        className="truncate select-text data-[strong]:font-medium"
        data-strong={strong || undefined}
      >
        {name}
      </span>
    </span>
  );
}

/** A workspace member in a table cell: picture and name, or a dash when nobody. */
export function MemberCell({ member }: { member: Member | null | undefined }) {
  if (!member) return <EmptyCellDash />;

  return <NameWithMark mark={<MemberAvatar member={member} />} name={member.name} />;
}

/** A vendor's logo from our storage, or its initials. */
export function VendorLogo({
  vendor,
  size = MARK_SIZE,
}: {
  vendor: { readonly name: string; readonly logo: string | null };
  size?: "xs" | "sm" | "lg";
}) {
  return <EntityLogo name={vendor.name} size={size} src={vendor.logo} />;
}

/** A control's code that opens its sheet: an SCF id such as `IAC-02`, or a custom code. */
export function ControlLink({ id, code }: { id: string; code: string }) {
  const openRecord = useOpenRecord();

  return (
    <button
      className="truncate font-mono text-xs tabular-nums outline-none select-text pointer-fine:hover:underline focus-visible:underline"
      onClick={(event) => {
        event.stopPropagation();
        void openRecord("control", id);
      }}
      type="button"
    >
      {code}
    </button>
  );
}

/** A record's name that opens its sheet, inside a sheet or a list. */
export function RecordLink({ onOpen, children }: { onOpen: () => void; children: string }) {
  return (
    <button
      className="min-w-0 truncate text-left outline-none select-text pointer-fine:hover:underline focus-visible:underline"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      type="button"
    >
      {children}
    </button>
  );
}

/** "Mar 3, 2026", a dash when empty, and "Overdue" emphasised after it when it has passed. */
export function DueDate({ value, done = false }: { value: string | null; done?: boolean }) {
  const now = useMinuteClock();

  if (!value) return <EmptyCellDash />;

  const date = new Date(value);
  const overdue = !done && date.getTime() < now;

  return (
    <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
      <span className="truncate text-muted-foreground">
        {new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        }).format(date)}
      </span>
      {overdue ? <span className="shrink-0 font-medium text-foreground">Overdue</span> : null}
    </span>
  );
}
