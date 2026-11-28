import information from "@carbon/icons/es/information/16.js";
import type { ReactNode } from "react";
import { Icon } from "../components/icon";

// Adapted from comp-neo's status-banner.tsx, with one neutral look and no
// tones (spec 8.7): a band under the page header while something about the
// page needs attention, such as a newer preset version. An `information`
// icon, the lead sentence in medium weight, the detail in muted text (only
// when the container is wide), and small actions at the end of the line.

export function StatusBanner({
  label,
  lead,
  detail,
  actions,
}: {
  /** Names the band as a landmark, such as "Preset update". */
  label: string;
  /** The one sentence that must show. */
  lead: ReactNode;
  /** More about it; it leaves when the container is narrow. */
  detail?: ReactNode;
  /** Small buttons: `Button size="xs" variant="outline"`. */
  actions?: ReactNode;
}) {
  return (
    <aside
      aria-label={label}
      className="flex shrink-0 items-center gap-3 border-b bg-background px-4 py-2 text-sm"
      data-slot="status-banner"
    >
      <Icon icon={information} className="text-muted-foreground" />
      <p className="min-w-0 flex-1 truncate">
        <span className="font-medium">{lead}</span>
        {detail ? <span className="wide-only text-muted-foreground"> {detail}</span> : null}
      </p>
      {actions ? <div className="flex shrink-0 gap-2 select-none">{actions}</div> : null}
    </aside>
  );
}
