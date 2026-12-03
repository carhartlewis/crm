import warning from "@carbon/icons/es/warning/16.js";
import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/dialog";
import { EntityLogo } from "../../components/entity-logo";
import { Icon } from "../../components/icon";
import { keyedLines } from "./list-keys";
import type { AppRef } from "./types";

// What publishing a workflow puts live (spec 8.7), adapted from comp-neo's
// publish-summary.tsx and confirm-publish-dialog.tsx. The sections are the
// same in the header's Publish dialog and the chat's publish approval card:
// what must be fixed first, Starts when, Steps, What it may change, and
// connected apps. The "What changed" form is the app's (TanStack Form with the
// shared rule from @comp/workflows): pass it as the dialog's children, with its
// own footer and `Button loading={isPending || isSuccess}`.

export type PublishSummaryData = {
  /** What must be fixed before publishing, one sentence each. */
  blockers?: readonly string[];
  /** One sentence per trigger. */
  startsWhen: readonly string[];
  /** One line per step. */
  steps: readonly string[];
  /** The write grants, one line each. */
  writes?: readonly string[];
  apps?: readonly AppRef[];
};

export const PUBLISH_COPY = {
  fixFirst: "Fix these first",
  startsWhen: "Starts when",
  steps: "Steps",
  writes: "What it may change",
  apps: "Connected apps",
} as const;

function Lines({ label, lines }: { label: string; lines: readonly string[] }) {
  if (lines.length === 0) return null;

  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-medium select-none">{label}</h3>
      <ul className="flex flex-col gap-0.5">
        {keyedLines(lines).map(({ key, item: line }) => (
          <li className="text-sm text-pretty text-muted-foreground select-text" key={key}>
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}

const NO_LINES: readonly string[] = [];

const NO_APPS: readonly AppRef[] = [];

/** The sections of a publish, one after the other. Empty sections drop out. */
export function PublishSummary({
  blockers = NO_LINES,
  startsWhen,
  steps,
  writes = NO_LINES,
  apps = NO_APPS,
}: PublishSummaryData) {
  return (
    <div className="flex flex-col gap-3" data-slot="workflow-publish-summary">
      {blockers.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium select-none">{PUBLISH_COPY.fixFirst}</h3>
          <ul className="flex flex-col gap-1">
            {keyedLines(blockers).map(({ key, item: line }) => (
              <li className="flex items-start gap-2 text-sm text-pretty text-foreground" key={key}>
                <Icon icon={warning} className="mt-0.5" />
                <span className="min-w-0 select-text">{line}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Lines label={PUBLISH_COPY.startsWhen} lines={startsWhen} />
      <Lines label={PUBLISH_COPY.steps} lines={steps} />
      <Lines label={PUBLISH_COPY.writes} lines={writes} />
      {apps.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium select-none">{PUBLISH_COPY.apps}</h3>
          <ul className="flex flex-wrap gap-2">
            {apps.map((app) => (
              <li
                className="flex items-center gap-1.5 text-sm text-muted-foreground"
                key={app.name}
              >
                <EntityLogo name={app.name} size="xs" src={app.logo} />
                {app.name}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** The Publish dialog: the summary, then the app's "What changed" form. */
export function PublishDialog({
  open,
  onOpenChange,
  title,
  description,
  summary,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  summary: PublishSummaryData;
  /** The note form, with its footer and submit button. */
  children: ReactNode;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md" data-slot="workflow-publish-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className="max-h-96 overflow-y-auto">
          <PublishSummary {...summary} />
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
