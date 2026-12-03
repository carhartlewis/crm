import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { SidebarGroup, SidebarGroupLabel } from "@comp/ui/components/sidebar";
import { type ReactNode, useId } from "react";
import { type SidebarSection, setSectionOpen, useSectionOpen } from "../../lib/sidebar-sections.ts";

const ChevronIcon = carbonIcon(chevronRight);

/**
 * A sidebar section that opens and closes from its label, as in Linear: a chevron after the
 * label shows on hover (or focus), pointing down while open and right while closed. A closed
 * section still shows the row you are on (`data-section-closed` in styles.css hides the rest),
 * so the open chat or page never disappears. Open by default; the choice is kept per person on
 * this device (`lib/sidebar-sections.ts`). `collapsible={false}` keeps a section always open
 * with a plain label (Pinned: the pages are few and always wanted).
 */
export function NavSection({
  userId,
  section,
  label,
  action,
  collapsible = true,
  children,
}: {
  userId: string;
  section: SidebarSection;
  label: string;
  /** A button at the end of the label row, such as New folder. */
  action?: ReactNode;
  collapsible?: boolean;
  children: ReactNode;
}) {
  const open = useSectionOpen(userId, section);
  const contentId = useId();

  if (!collapsible) {
    return (
      <SidebarGroup>
        <SidebarGroupLabel>{label}</SidebarGroupLabel>
        {action}
        {children}
      </SidebarGroup>
    );
  }

  return (
    <SidebarGroup>
      <SidebarGroupLabel
        render={
          <button
            type="button"
            aria-label={label}
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setSectionOpen(userId, section, !open)}
          />
        }
        className="group/section w-full cursor-pointer"
      >
        <span className="flex items-center gap-1">
          {label}
          <ChevronIcon
            data-open={open || undefined}
            className="size-3.5 opacity-0 transition group-hover/section:opacity-100 group-focus-visible/section:opacity-100 data-open:rotate-90"
          />
        </span>
      </SidebarGroupLabel>
      {action}
      <div id={contentId} data-section-closed={open ? undefined : true}>
        {children}
      </div>
    </SidebarGroup>
  );
}
