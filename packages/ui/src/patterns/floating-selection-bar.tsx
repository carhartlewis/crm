import close from "@carbon/icons/es/close/16.js";
import { type ComponentProps, type ReactNode, useEffectEvent } from "react";
import { Button } from "../components/button";
import { cn } from "../lib/utils";
import { carbonIcon } from "../components/icon";
import { useMountEffect } from "../hooks/use-mount-effect";
import { UI_COPY } from "./ui-copy";

const CloseIcon = carbonIcon(close);

/** The parts of a key press the bar reads to decide whether Escape is its own. */
export interface EscapePress {
  readonly key: string;
  readonly defaultPrevented: boolean;
  /** An element (anything with `closest`), or another target. */
  readonly target: EventTarget | { closest(selector: string): object | null } | null;
}

/** A menu, dialog or field that handles Escape itself; inside one, Escape is not the bar's. */
const OWNS_ESCAPE = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/**
 * Whether Escape clears the selection: not when something else handled it, and not inside an
 * open menu or dialog, where Escape closes that first.
 */
export function escapeClearsSelection(press: EscapePress): boolean {
  if (press.key !== "Escape" || press.defaultPrevented) return false;

  const { target } = press;

  return !(target && "closest" in target && target.closest(OWNS_ESCAPE));
}

export interface FloatingSelectionBarProps {
  /** How many items are selected; the bar shows only while there is at least one. */
  readonly count: number;
  readonly onClear: () => void;
  /** The bar's accessible name. */
  readonly label?: string;
  /** The actions on the selection: buttons and dropdown menus, in order. */
  readonly children?: ReactNode;
  /**
   * Where the bar floats in its positioned container: over its bottom edge (`over`, the
   * default), or just above its top edge (`above`), so it never covers what the container holds,
   * such as a composer.
   */
  readonly placement?: "over" | "above";
}

/**
 * A pill floating at the bottom centre of its positioned container while items are selected:
 * the count, a button that clears the selection, then the actions. Escape clears it too. It
 * rises in on its own (a fade under reduced motion) and takes no clicks outside the pill.
 */
export function FloatingSelectionBar({
  count,
  onClear,
  label = UI_COPY.selectionActions,
  children,
  placement = "over",
}: FloatingSelectionBarProps) {
  if (count === 0) return null;

  return (
    <div
      data-placement={placement}
      className={cn(
        "pointer-events-none absolute inset-x-0 z-20 flex justify-center px-4",
        placement === "above" ? "bottom-full pb-3" : "bottom-4",
      )}
    >
      <EscapeClears onClear={onClear} />
      <section
        aria-label={label}
        data-slot="floating-selection-bar"
        className="pointer-events-auto flex max-w-full animate-enter items-center gap-1 rounded-full border bg-popover p-1 text-popover-foreground shadow-lg"
      >
        <span
          aria-live="polite"
          className="shrink-0 rounded-full bg-muted px-3 py-1 text-sm font-medium tabular-nums"
        >
          {UI_COPY.selectedCount(count)}
        </span>
        <SelectionBarButton size="icon-sm" aria-label={UI_COPY.clearSelection} onClick={onClear}>
          <CloseIcon />
        </SelectionBarButton>
        {children ? <div className="flex min-w-0 items-center gap-1">{children}</div> : null}
      </section>
    </div>
  );
}

/**
 * An action in the bar: a ghost button shaped to the pill. Pass it as a menu trigger's `render`
 * for a dropdown of actions.
 */
export function SelectionBarButton({
  className,
  size = "sm",
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size={size} className={cn("rounded-full", className)} {...props} />
  );
}

/** Listens for Escape while the bar is up; mounted with it, so it never outlives the selection. */
function EscapeClears({ onClear }: { onClear: () => void }) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (escapeClearsSelection(event)) onClear();
  });

  useMountEffect(() => {
    document.addEventListener("keydown", onKeyDown);

    return () => document.removeEventListener("keydown", onKeyDown);
  });

  return null;
}
