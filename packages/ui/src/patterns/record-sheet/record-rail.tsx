import { cn } from "../../lib/utils";
import { UI_COPY } from "@comp/ui/patterns/ui-copy";
import arrowUpRight16 from "@carbon/icons/es/arrow--up-right/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import type { ReactNode } from "react";
import { orderFacts, type RailFactKind } from "./rail-fact-kinds";

const ArrowUpRightIcon = carbonIcon(arrowUpRight16);

export function RecordRail({ children }: { children: ReactNode }) {
  return (
    <aside
      aria-label={UI_COPY.recordDetails}
      className="flex w-full min-w-0 shrink-0 flex-col gap-4 border-t px-5 py-4 group-data-[mode=sheet]/adaptive-sheet:w-64 group-data-[mode=sheet]/adaptive-sheet:overflow-y-auto group-data-[mode=sheet]/adaptive-sheet:border-t-0 group-data-[mode=sheet]/adaptive-sheet:border-l"
    >
      {children}
    </aside>
  );
}

export type RailFactItem = {
  kind: RailFactKind;
  label: string;
  value: ReactNode;
};

export function RailFacts({ facts }: { facts: readonly RailFactItem[] }) {
  return (
    <dl className="flex min-w-0 flex-col">
      {orderFacts(facts).map((fact) => (
        <RailFact key={fact.label} {...fact} />
      ))}
    </dl>
  );
}

function RailFact({ kind, label, value }: RailFactItem) {
  return (
    <div className="flex min-w-0 flex-col gap-1 py-1.5 text-body first:pt-0">
      <dt className="text-label text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "flex min-w-0 items-center gap-1.5 wrap-anywhere text-foreground",
          kind === "code" && "font-mono",
          kind === "count" && "tabular-nums",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function RailMuted({ children }: { children: ReactNode }) {
  return <span className="truncate text-muted-foreground">{children}</span>;
}

export function RailLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="group/rail-link inline-flex min-w-0 items-center gap-1 rounded-sm text-foreground outline-none"
      href={href}
      rel="noreferrer noopener"
      target="_blank"
    >
      <span className="truncate underline decoration-input underline-offset-3">{children}</span>
      <ArrowUpRightIcon className="hidden size-3 shrink-0 text-muted-foreground group-hover/rail-link:block group-focus-visible/rail-link:block" />
    </a>
  );
}
