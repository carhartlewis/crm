import overflowMenuHorizontal16 from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import { Button } from "@comp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { Skeleton } from "@comp/ui/components/skeleton";
import { cn } from "../../lib/utils";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  type AdaptiveSheetFrame,
  AdaptiveSheetTitle,
  useAdaptiveSheetFrame,
  useAdaptiveSheetMode,
} from "@comp/ui/patterns/adaptive-sheet";
import { CloseGlyph } from "@comp/ui/patterns/close-glyph";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { UI_COPY } from "@comp/ui/patterns/ui-copy";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useRef,
} from "react";
import { RecordRail } from "./record-rail";
import { type RecordTabSpec, RecordTabs } from "./record-tabs";

const EllipsisIcon = carbonIcon(overflowMenuHorizontal16);

const RecordTitleContext = createContext<RefObject<HTMLHeadingElement | null> | null>(null);

/**
 * The host's sheet, set inside `RecordSheetHost`: a `RecordSheet` rendered directly in it renders
 * its content into the host's sheet. One opened from a sheet inside the host (a memory source
 * from a record's Knowledge tab) opens its own sheet over that one.
 */
const RecordSheetHostContext = createContext<AdaptiveSheetFrame | null>(null);

function HostedContent({ children }: { children: ReactNode }) {
  const frame = useAdaptiveSheetFrame();

  return <RecordSheetHostContext value={frame}>{children}</RecordSheetHostContext>;
}

type RecordSheetProps<Tab extends string> = {
  open: boolean;
  onClose: () => void;
  label: string;
  header: ReactNode;
  /** Key figures under the header (`RecordStats`), shown on every tab. */
  stats?: ReactNode;
  tabs: RecordTabSpec<Tab>[];
  tab: Tab;
  onTabChange: (tab: Tab) => void;
  /** The details rail beside the tabs; leave it out for full-width tabs. */
  rail?: ReactNode;
  loading?: boolean;
  placeholder?: ReactNode;
};

/**
 * One sheet frame shared by records that open from one another (a company, then one of its
 * contacts). The frame stays open while the record inside changes, so moving between records
 * swaps the content in place instead of sliding one sheet out and another in. Each `RecordSheet`
 * inside renders only its content; render one at a time.
 */
export function RecordSheetHost({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);

  return (
    <RecordTitleContext value={title}>
      <AdaptiveSheet
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        open={open}
        size="wide"
        frame
      >
        <AdaptiveSheetContent
          className="gap-0 p-0"
          initialFocus={() => title.current}
          showCloseButton={false}
        >
          <HostedContent>{children}</HostedContent>
        </AdaptiveSheetContent>
      </AdaptiveSheet>
    </RecordTitleContext>
  );
}

export function RecordSheet<Tab extends string>({
  open,
  onClose,
  ...content
}: RecordSheetProps<Tab>) {
  const host = useContext(RecordSheetHostContext);
  const frame = useAdaptiveSheetFrame();
  const title = useRef<HTMLHeadingElement>(null);

  if (host !== null && host === frame) return <RecordSheetBody {...content} onClose={onClose} />;

  return (
    <RecordTitleContext value={title}>
      <AdaptiveSheet
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        open={open}
        size="wide"
      >
        <AdaptiveSheetContent
          className="gap-0 p-0"
          initialFocus={() => title.current}
          showCloseButton={false}
        >
          <RecordSheetBody {...content} onClose={onClose} />
        </AdaptiveSheetContent>
      </AdaptiveSheet>
    </RecordTitleContext>
  );
}

function RecordSheetBody<Tab extends string>({
  onClose,
  label,
  header,
  stats,
  tabs,
  tab,
  onTabChange,
  rail,
  loading = false,
  placeholder,
}: Omit<RecordSheetProps<Tab>, "open">) {
  const mode = useAdaptiveSheetMode();
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  const fills = active?.fills === true && !loading && mode === "sheet";

  return (
    <>
      <div className="sr-only">
        <AdaptiveSheetTitle>{label}</AdaptiveSheetTitle>
      </div>

      <div className="flex h-13 shrink-0 items-center justify-between border-b px-4 group-data-[mode=sheet]/adaptive-sheet:pr-6 group-data-[mode=sheet]/adaptive-sheet:pl-8">
        <span className="truncate text-label text-muted-foreground">{label}</span>
        <Button aria-label={UI_COPY.close} onClick={onClose} size="icon-sm" variant="ghost">
          <CloseGlyph />
        </Button>
      </div>

      {loading ? <RecordHeaderSkeleton label={label} /> : header}
      {loading ? null : stats}

      {placeholder ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-6 text-center text-muted-foreground">
          {placeholder}
        </div>
      ) : (
        <div
          aria-busy={loading || undefined}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden text-pretty select-text group-data-[mode=sheet]/adaptive-sheet:flex-row group-data-[mode=sheet]/adaptive-sheet:gap-12 group-data-[mode=sheet]/adaptive-sheet:overflow-hidden group-data-[mode=sheet]/adaptive-sheet:px-8 group-data-[mode=sheet]/adaptive-sheet:pt-5"
        >
          <div className="flex w-full min-w-0 shrink-0 flex-col gap-4.5 px-4 pt-3 pb-6 group-data-[mode=sheet]/adaptive-sheet:min-h-0 group-data-[mode=sheet]/adaptive-sheet:flex-1 group-data-[mode=sheet]/adaptive-sheet:shrink group-data-[mode=sheet]/adaptive-sheet:px-0 group-data-[mode=sheet]/adaptive-sheet:pt-0 group-data-[mode=sheet]/adaptive-sheet:pb-0">
            {tabs.length > 1 ? (
              <RecordTabs onChange={onTabChange} tabs={tabs} value={active?.id ?? tab} />
            ) : null}
            <div
              className={cn(
                "flex min-w-0 flex-col gap-4.5 *:shrink-0 group-data-[mode=sheet]/adaptive-sheet:min-h-0 group-data-[mode=sheet]/adaptive-sheet:flex-1 group-data-[mode=sheet]/adaptive-sheet:pb-6",
                fills
                  ? "overflow-hidden"
                  : "group-data-[mode=sheet]/adaptive-sheet:overflow-y-auto group-data-[mode=sheet]/adaptive-sheet:overflow-x-hidden",
              )}
            >
              {loading ? <SectionSkeleton /> : active?.content}
            </div>
          </div>
          {rail === undefined ? null : <RecordRail>{loading ? <RailSkeleton /> : rail}</RecordRail>}
        </div>
      )}
    </>
  );
}

/**
 * The record title's ref. A title that mounts while focus has left the sheet takes it: in a
 * `RecordSheetHost` the link that opened this record was in the record before it and is gone.
 */
function useTitleRef() {
  const titleRef = useContext(RecordTitleContext);

  return useCallback(
    (node: HTMLHeadingElement | null) => {
      if (titleRef) titleRef.current = node;

      const popup = node?.closest("[data-slot='sheet-content'], [data-slot='drawer-content']");
      const focused = node?.ownerDocument.activeElement;

      if (node && popup && (focused === popup || !popup.contains(focused ?? null))) {
        node.focus({ preventScroll: true });
      }
    },
    [titleRef],
  );
}

export type RecordMenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  /** Goes in the last group, after a separator, without the destructive tone. */
  separate?: boolean;
  disabled?: boolean;
};

const NO_ITEMS: readonly RecordMenuItem[] = [];

function RecordMenuContent({ items }: { items: readonly RecordMenuItem[] }) {
  const last = (item: RecordMenuItem) => item.destructive === true || item.separate === true;
  const regular = items.filter((item) => !last(item));
  const destructive = items.filter(last);

  const render = (item: RecordMenuItem) => (
    <DropdownMenuItem
      disabled={item.disabled}
      key={item.id}
      onClick={item.onSelect}
      variant={item.destructive ? "destructive" : "default"}
    >
      {item.icon}
      {item.label}
    </DropdownMenuItem>
  );

  return (
    <DropdownMenuContent align="end" className="min-w-48">
      {regular.length > 0 ? <DropdownMenuGroup>{regular.map(render)}</DropdownMenuGroup> : null}
      {regular.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
      {destructive.length > 0 ? (
        <DropdownMenuGroup>{destructive.map(render)}</DropdownMenuGroup>
      ) : null}
    </DropdownMenuContent>
  );
}

export function RecordMenu({ items }: { items: readonly RecordMenuItem[] }) {
  if (items.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={UI_COPY.moreActions}
        render={<Button size="icon-sm" variant="outline" />}
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <RecordMenuContent items={items} />
    </DropdownMenu>
  );
}

export function RecordRowMenu({
  label,
  items,
}: {
  label: string;
  items: readonly RecordMenuItem[];
}) {
  if (items.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        render={
          <Button
            className="-my-1 text-muted-foreground aria-expanded:text-foreground pointer-fine:hover:text-foreground"
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <RecordMenuContent items={items} />
    </DropdownMenu>
  );
}

function RecordActionButtons({ actions }: { actions: readonly RecordMenuItem[] }) {
  return actions.map((action) => (
    <Button
      className={cn(action.destructive && "text-destructive pointer-fine:hover:text-destructive")}
      disabled={action.disabled}
      key={action.id}
      onClick={action.onSelect}
      size="sm"
      type="button"
      variant="outline"
    >
      {action.icon}
      {action.label}
    </Button>
  ));
}

export function RecordHeader({
  title,
  code,
  leading,
  subtitle,
  badges,
  controls,
  actions = NO_ITEMS,
  menu = NO_ITEMS,
}: {
  title: string;
  code?: string;
  /** A logo or avatar before the title. */
  leading?: ReactNode;
  /** One muted line under the title, such as `domain · city · industry`. */
  subtitle?: ReactNode;
  /** Status lines under the subtitle, such as "Primary contact at …". */
  badges?: ReactNode;
  /** Custom controls before the action buttons, such as a stage picker. */
  controls?: ReactNode;
  actions?: readonly RecordMenuItem[];
  menu?: readonly RecordMenuItem[];
}) {
  const titleRef = useTitleRef();
  const mode = useAdaptiveSheetMode();
  const showCode = code !== undefined && code !== title;

  return (
    <header className="shrink-0 border-b px-4 py-3 select-text group-data-[mode=sheet]/adaptive-sheet:px-8">
      <div className="flex min-w-0 items-start gap-3">
        {leading ? <div className="flex shrink-0 pt-0.5">{leading}</div> : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2
            className="truncate text-title outline-none"
            ref={titleRef}
            tabIndex={-1}
            title={title}
          >
            {title}
          </h2>
          {showCode ? (
            <p className="truncate font-mono text-caption text-muted-foreground">{code}</p>
          ) : null}
          {subtitle ? (
            <div className="flex min-w-0 items-center gap-1.5 truncate text-label text-muted-foreground">
              {subtitle}
            </div>
          ) : null}
          {badges ? (
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-3 text-label text-muted-foreground">
              {badges}
            </div>
          ) : null}
        </div>
        {mode === "sheet" ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {controls}
            <RecordActionButtons actions={actions} />
            <RecordMenu items={menu} />
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            {controls}
            <RecordMenu items={[...actions, ...menu]} />
          </div>
        )}
      </div>
    </header>
  );
}

export type RecordStat = {
  readonly label: string;
  readonly value: ReactNode;
};

/**
 * A record's key figures as one strip of equal cells (Open pipeline, Open deals, Next close,
 * Owner): label above, value below; values truncate as the sheet narrows.
 */
export function RecordStats({ stats }: { stats: readonly RecordStat[] }) {
  return (
    <dl className="flex shrink-0 border-b bg-muted/40 select-text">
      {stats.map((stat) => (
        <div
          className="flex min-w-0 flex-1 basis-0 flex-col gap-1 border-r px-4 py-3 last:border-r-0 group-data-[mode=sheet]/adaptive-sheet:first:pl-8"
          key={stat.label}
        >
          <dt className="truncate text-label text-muted-foreground">{stat.label}</dt>
          <dd className="flex min-w-0 items-center gap-2 truncate font-medium text-body tabular-nums">
            {stat.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function RecordHeaderSkeleton({ label }: { label: string }) {
  const titleRef = useTitleRef();

  return (
    <header className="shrink-0 border-b px-4 py-3 group-data-[mode=sheet]/adaptive-sheet:px-8">
      <h2 className="flex h-12 min-w-0 items-center outline-none" ref={titleRef} tabIndex={-1}>
        <span className="sr-only">{UI_COPY.loadingRecord(label)}</span>
        <SkeletonLine size="lg" width="64" />
      </h2>
    </header>
  );
}

function SectionSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-7 items-center">
        <SkeletonLine width="24" />
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

const RAIL_SKELETON_ROWS = ["first", "second", "third", "fourth", "fifth"];

function RailSkeleton() {
  return (
    <div className="flex min-w-0 flex-col">
      {RAIL_SKELETON_ROWS.map((row) => (
        <div className="flex min-h-9 min-w-0 items-center justify-between gap-3" key={row}>
          <SkeletonLine width="24" />
          <SkeletonLine width="40" />
        </div>
      ))}
    </div>
  );
}
