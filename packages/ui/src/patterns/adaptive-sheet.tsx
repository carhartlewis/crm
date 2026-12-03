import { cn } from "../lib/utils";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@comp/ui/components/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@comp/ui/components/sheet";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";

type AdaptiveSheetMode = "sheet" | "drawer";

export type AdaptiveSheetSize = "standard" | "wide";

const DRAWER_HEIGHT_CLASS = "data-[swipe-axis=y]:drawer-content-height";

/** Sheet mode only shows from 64rem, so a width needs no breakpoints. `--sheet-wide`: globals.css. */
const SHEET_WIDTHS: Record<AdaptiveSheetSize, string> = {
  standard: "42rem",
  wide: "var(--sheet-wide)",
};

/** How much narrower a sheet opened from inside another sheet is, so the parent stays in view. */
const NESTED_INSET = "6rem";

const SHEET_WIDTH_CLASS = "data-[side=right]:w-(--sheet-width) data-[side=right]:sm:max-w-none";

/** Dims the sheet underneath a nested one: the nested sheet's own backdrop, over the parent only. */
const NESTED_OVERLAY_CLASS =
  "before:absolute before:inset-y-2 before:right-2 before:w-(--parent-sheet-width) before:rounded-xl before:bg-black/20";

/** One per open sheet; its identity tells a sheet which frame it renders in. */
export type AdaptiveSheetFrame = {
  readonly mode: AdaptiveSheetMode;
  readonly size: AdaptiveSheetSize;
  readonly frame: boolean;
  /** Its width as a CSS expression, for sheets opened from inside it. */
  readonly width: string;
  /** The width of the sheet it opened from, or null when it opened over the page. */
  readonly parentWidth: string | null;
};

const AdaptiveSheetContext = createContext<AdaptiveSheetFrame | null>(null);

export function useAdaptiveSheetMode() {
  return useContext(AdaptiveSheetContext)?.mode ?? "sheet";
}

/** The sheet this renders in, or null outside any sheet. */
export function useAdaptiveSheetFrame() {
  return useContext(AdaptiveSheetContext);
}

const DRAWER_STORES = {
  standard: createDrawerStore("(width < 64rem)"),
  wide: createDrawerStore("(width < 64rem)"),
};

function createDrawerStore(media: string) {
  return {
    subscribe(onChange: () => void) {
      const query = window.matchMedia(media);
      query.addEventListener("change", onChange);

      return () => query.removeEventListener("change", onChange);
    },
    getSnapshot() {
      return window.matchMedia(media).matches;
    },
  };
}

function getServerDrawerMode() {
  return false;
}

export function AdaptiveSheet({
  open,
  onOpenChange,
  children,
  size = "standard",
  frame = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  size?: AdaptiveSheetSize;
  /**
   * Holds sheets that cover it exactly (`RecordSheetHost`): a sheet inside opens at its own width.
   * Inside any other sheet, a sheet opens narrower than its parent, with the parent in view.
   */
  frame?: boolean;
}) {
  const store = DRAWER_STORES[size];
  const parent = useContext(AdaptiveSheetContext);

  const drawer = useSyncExternalStore(store.subscribe, store.getSnapshot, getServerDrawerMode);

  const mode: AdaptiveSheetMode = drawer ? "drawer" : "sheet";

  const parentWidth = parent === null || parent.frame ? null : parent.width;

  const width =
    parentWidth === null
      ? SHEET_WIDTHS[size]
      : `min(${SHEET_WIDTHS[size]}, calc(${parentWidth} - ${NESTED_INSET}))`;

  const context = useMemo(
    () => ({ mode, size, frame, width, parentWidth }),
    [mode, size, frame, width, parentWidth],
  );

  return (
    <AdaptiveSheetContext value={context}>
      {mode === "drawer" ? (
        <Drawer onOpenChange={(next) => onOpenChange(next)} open={open} showSwipeHandle>
          {children}
        </Drawer>
      ) : (
        <Sheet onOpenChange={(next) => onOpenChange(next)} open={open}>
          {children}
        </Sheet>
      )}
    </AdaptiveSheetContext>
  );
}

export function AdaptiveSheetContent({
  className,
  children,
  initialFocus,
  finalFocus,
  onKeyDown,
  showCloseButton,
}: {
  className?: string;
  children: ReactNode;
  initialFocus?: () => HTMLElement | null;
  finalFocus?: RefObject<HTMLElement | null>;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  showCloseButton?: boolean;
}) {
  const sheet = useContext(AdaptiveSheetContext);
  const mode = sheet?.mode ?? "sheet";
  const parentWidth = sheet?.parentWidth ?? null;

  // SAFETY: React.CSSProperties does not model CSS custom properties; every key here is a `--*` variable with a string value.
  const style = { "--sheet-width": sheet?.width ?? SHEET_WIDTHS.standard } as CSSProperties;

  // SAFETY: React.CSSProperties does not model CSS custom properties; every key here is a `--*` variable with a string value.
  const parentStyle = { "--parent-sheet-width": parentWidth ?? undefined } as CSSProperties;

  const overlayStyle = parentWidth === null ? undefined : parentStyle;

  if (mode === "drawer") {
    return (
      <DrawerContent
        className={cn("group/adaptive-sheet", DRAWER_HEIGHT_CLASS)}
        data-mode={mode}
        finalFocus={finalFocus}
        initialFocus={initialFocus}
        onKeyDown={onKeyDown}
      >
        {children}
      </DrawerContent>
    );
  }

  return (
    <SheetContent
      className={cn("group/adaptive-sheet outline-none", SHEET_WIDTH_CLASS, className)}
      data-mode={mode}
      data-size={sheet?.size ?? "standard"}
      finalFocus={finalFocus}
      initialFocus={initialFocus}
      onKeyDown={onKeyDown}
      overlayClassName={parentWidth === null ? undefined : NESTED_OVERLAY_CLASS}
      overlayStyle={overlayStyle}
      showCloseButton={showCloseButton}
      style={style}
    >
      {children}
    </SheetContent>
  );
}

export function AdaptiveSheetHeader({ className, ...props }: ComponentProps<"div">) {
  return useAdaptiveSheetMode() === "drawer" ? (
    <DrawerHeader
      className={cn("group-data-[swipe-axis=y]/drawer-popup:text-left", className)}
      {...props}
    />
  ) : (
    <SheetHeader className={className} {...props} />
  );
}

export function AdaptiveSheetFooter(props: ComponentProps<"div">) {
  return useAdaptiveSheetMode() === "drawer" ? (
    <DrawerFooter {...props} />
  ) : (
    <SheetFooter {...props} />
  );
}

export function AdaptiveSheetTitle({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return useAdaptiveSheetMode() === "drawer" ? (
    <DrawerTitle className={className}>{children}</DrawerTitle>
  ) : (
    <SheetTitle className={className}>{children}</SheetTitle>
  );
}

export function AdaptiveSheetDescription({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return useAdaptiveSheetMode() === "drawer" ? (
    <DrawerDescription className={className}>{children}</DrawerDescription>
  ) : (
    <SheetDescription className={className}>{children}</SheetDescription>
  );
}
