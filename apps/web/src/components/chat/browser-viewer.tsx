import {
  type ReactNode,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { desktopBridge, nativeChatKey } from "@comp/core/desktop";
import { CookieImportDialog } from "./cookie-import-dialog.tsx";
import { browserAction, parseBrowserCookies } from "@comp/core/browser";
import { STREAM_MAX_FPS, type BrowserState, type ViewerInput } from "@comp/core/browser-stream";
import type { AgentActivityView } from "@comp/ui/components/agent-activity-view";
import { AgentCursor } from "@comp/ui/components/agent-cursor";
import { Button, buttonVariants } from "@comp/ui/components/button";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { Input } from "@comp/ui/components/input";
import { carbonIcon } from "@comp/ui/components/icon";
import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import arrowRight from "@carbon/icons/es/arrow--right/16.js";
import renew from "@carbon/icons/es/renew/16.js";
import more from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import { cn } from "@comp/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import add from "@carbon/icons/es/add/16.js";
import {
  browserActionOptions,
  browserBase,
  browserDisplayStore,
  importSignInsOptions,
  signInImportStore,
  signInSourceOptions,
  browserViewport,
  stepZoom,
  type BrowserDisplay,
} from "../../lib/browser.ts";
import { canvasTarget, createFramePainter } from "../../lib/browser-painter.ts";
import { watchWhileVisible } from "../../lib/browser-watching.ts";
import {
  nativeBrowsers,
  nativeShownTab,
  nextFollow,
  pickTab,
  type PaneFollow,
} from "../../lib/native-browser.ts";
import { NativePage } from "./native-page.tsx";
import { PaneActivity } from "./pane-activity.tsx";
import {
  createBrowserStream,
  pagePoint,
  readBrowserFrame,
  type BrowserStream,
} from "../../lib/browser-stream.ts";

const Back = carbonIcon(arrowLeft),
  Forward = carbonIcon(arrowRight),
  Reload = carbonIcon(renew),
  More = carbonIcon(more),
  Add = carbonIcon(add);

type BrowserSession = { chatId: string; sessionId: string };

export function BrowserPreview({
  session,
  callId,
  onOpen,
}: {
  session: BrowserSession;
  callId: string;
  onOpen: () => void;
}) {
  const base = browserBase(session.chatId, session.sessionId);

  const frame = useQuery({
    queryKey: ["browser", base, "preview", callId],
    queryFn: async ({ signal }) => {
      const read = await readBrowserFrame(base, signal);

      return read && { src: jpegUrl(read.jpeg), title: read.title };
    },
    gcTime: 0,
    staleTime: Infinity,
  });

  if (!frame.data) return null;

  return (
    <button
      type="button"
      className="flex w-64 max-w-full flex-col overflow-hidden rounded-lg border bg-background text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      aria-label="Open shared browser"
      title={frame.data.title}
      onClick={onOpen}
    >
      <img
        src={frame.data.src}
        alt=""
        className="aspect-video w-full object-cover object-top"
        draggable={false}
      />
      <span className="w-full truncate px-2.5 py-1.5 text-xs">{frame.data.title || "Browser"}</span>
    </button>
  );
}

export default function BrowserViewer({ session }: { session: BrowserSession | undefined }) {
  return session ? <SharedBrowser session={session} /> : <ExternalAddress />;
}

function addressAction(value: string) {
  const address = value.trim();
  const url = /^https?:\/\//i.test(address) ? address : `https://${address}`;

  return browserAction.safeParse({ type: "navigate", url });
}

function ExternalAddress() {
  const form = useForm({
    defaultValues: { address: "" },
    onSubmit: ({ value }) => {
      const action = addressAction(value.address);

      if (action.success && action.data.type === "navigate")
        window.open(action.data.url, "_blank", "noopener,noreferrer");
    },
  });

  return (
    <div className="shrink-0 border-b p-2">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <form.Field
          name="address"
          validators={{
            onSubmit: ({ value }) =>
              addressAction(value).success ? undefined : "Enter a valid website address.",
          }}
        >
          {(field) => (
            <div className="min-w-0 flex-1">
              <Input
                aria-label="Website address"
                aria-invalid={field.state.meta.errors.length > 0}
                placeholder="Enter a website address"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              />
              {field.state.meta.errors.length > 0 && (
                <p role="alert" className="mt-1 text-xs text-destructive">
                  {field.state.meta.errors[0]}
                </p>
              )}
            </div>
          )}
        </form.Field>
      </form>
    </div>
  );
}

/** A frame as an image address, for the chat card's still preview. */
/**
 * A tab's name in the strip: its title, else the site it is on or opening (a page still loading
 * has no title yet), else "New tab".
 */
function tabLabel(tab: { readonly title: string; readonly url: string }) {
  if (tab.title) return tab.title;

  try {
    const { protocol, hostname } = new URL(tab.url);

    if (protocol === "http:" || protocol === "https:") return hostname.replace(/^www\./, "");
  } catch {
    // Not an address yet, such as an empty new tab.
  }

  return "New tab";
}

function jpegUrl(jpeg: Uint8Array) {
  let binary = "";

  for (let index = 0; index < jpeg.length; index += 0x8000)
    binary += String.fromCharCode(...jpeg.subarray(index, index + 0x8000));

  return `data:image/jpeg;base64,${btoa(binary)}`;
}

function SharedBrowser({ session }: { session: BrowserSession }) {
  const base = browserBase(session.chatId, session.sessionId);
  // The stream connects when the pane subscribes, and closes with it (ADR 0047).
  const stream = useMemo(() => createBrowserStream(base), [base]);
  const view = useSyncExternalStore(stream.subscribe, stream.snapshot, () => null);
  const action = useMutation(browserActionOptions(base));
  const signInSource = useQuery(signInSourceOptions);

  // In the desktop app the chat's browser may be native (ADR 0049): main lists its tabs, and the
  // pane shows them as webviews laid over its page area.
  const nativeChats = useSyncExternalStore(
    nativeBrowsers.chats.subscribe,
    nativeBrowsers.chats.snapshot,
    nativeBrowsers.chats.server,
  );

  const chatKey = nativeChatKey(session.chatId, session.sessionId);
  const nativeState = view?.mode === "native" ? nativeChats.get(chatKey) : undefined;
  const nativeBridge = desktopBridge()?.nativeBrowser;
  const [picked, setPicked] = useState<string>();

  // The tab the person picked, else the agent's, else the first.
  const nativeShown = nativeState ? nativeShownTab(nativeState.tabs, picked) : undefined;

  // Each time the pane follows the agent to another tab, the host fades that tab in (ADR 0065).
  const [follow, setFollow] = useState<PaneFollow>({ tab: undefined, agent: undefined, reveal: 0 });
  const agentTab = nativeState?.tabs.find((tab) => tab.agent)?.id;
  const nextPaneFollow = nextFollow(follow, nativeShown, picked, agentTab);

  if (nextPaneFollow !== follow) setFollow(nextPaneFollow);

  const nativeWebview = () =>
    nativeShown ? nativeBrowsers.webview(chatKey, nativeShown.id) : undefined;

  const importSignIns = useMutation(
    importSignInsOptions(session.chatId, session.sessionId, nativeState?.partition),
  );

  const openNativeTab = useMutation({
    mutationFn: async () => {
      if (!nativeBridge) throw new Error("Open this chat in the desktop app.");

      return nativeBridge.openTab(chatKey, "about:blank");
    },
    onSuccess: setPicked,
  });

  const clearNativeCookies = useMutation({
    mutationFn: async (partition: string) => nativeBridge?.clearCookies(partition),
    onSuccess: () => toast.success("Cleared this browser's cookies"),
  });

  const signIns = useSyncExternalStore(
    signInImportStore.subscribe,
    signInImportStore.snapshot,
    signInImportStore.server,
  );

  const resize = useMutation({
    ...browserActionOptions(base),
    mutationKey: ["browser", base, "resize"],
  });

  const display = useSyncExternalStore(
    browserDisplayStore.subscribe,
    browserDisplayStore.snapshot,
    browserDisplayStore.server,
  );

  // The page area's last measured size, so a zoom change can resize without measuring again.
  const pane = useRef<{ width: number; height: number } | null>(null);

  function sizePage(next: BrowserDisplay) {
    // A native page lays out at its slot's size; zoom and Desktop size apply there.
    if (pane.current && view?.connected && !nativeState)
      resize.mutate({
        type: "resize",
        ...browserViewport(pane.current, next, globalThis.devicePixelRatio ?? 1),
      });
  }

  function changeDisplay(next: BrowserDisplay) {
    browserDisplayStore.set(next);
    sizePage(next);
  }

  // Tab switches only change what this pane shows; tracked apart so the tab highlights at once.
  const select = useMutation({
    ...browserActionOptions(base),
    mutationKey: ["browser", base, "tab"],
  });

  const addressForm = useForm({
    defaultValues: { address: "" },
    validationLogic: revalidateLogic(),
    onSubmit: async ({ value }) => {
      const navigation = addressAction(value.address);

      if (!navigation.success || navigation.data.type !== "navigate") return;

      if (nativeState) await nativeWebview()?.loadURL(navigation.data.url);
      else await action.mutateAsync(navigation.data);
    },
  });

  const [focused, setFocused] = useState(false);
  // Import cookies in Browser options opens the same offer the pane makes by itself.
  const [importerOpen, setImporterOpen] = useState(false);
  // Browser options → Save sign-in for workflows (ADR 0058), in the desktop app's native browser.
  // Not now: this chat's browser stops asking until the pane opens again.
  const [dismissed, setDismissed] = useState(false);
  const [cookies, setCookies] = useState<ReturnType<typeof parseBrowserCookies> | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const loadCookies = useMutation({
    mutationFn: async (selected: File) => {
      if (selected.size > 1_000_000) throw new Error("Choose a cookie export smaller than 1 MB.");

      return parseBrowserCookies(JSON.parse(await selected.text()));
    },
    onSuccess: setCookies,
    gcTime: 0,
  });

  if (!view) return <ExternalAddress />;

  // A picked tab shows at once from its last frame; the browser catches up.
  const visible = stream.visibleTab();

  const tabs = nativeState
    ? nativeState.tabs.map((tab) => ({ ...tab, active: tab === nativeShown }))
    : view.tabs;

  const shown = nativeState
    ? tabs.find((tab) => tab.id === nativeShown?.id)
    : tabs.find((tab) => tab.id === visible);

  // The agent waits for the person to sign in on its tab.
  const waitingForSignin = view.signin !== null;
  // A native browser's own tabs work without the agent; the sandbox's need its browser running.
  const connected = nativeState ? true : view.connected;
  // The person and the agent share every tab.
  const usable = connected && (!nativeState || Boolean(shown));

  const error =
    action.error ??
    select.error ??
    loadCookies.error ??
    openNativeTab.error ??
    clearNativeCookies.error;

  const source = signInSource.data;
  const cookiesImported = nativeState ? nativeState.cookiesImported : view.cookiesImported;

  // The desktop offers its browser's cookies once per chat browser, until they are imported.
  const waiting = source && connected && !cookiesImported && !importSignIns.isSuccess;
  const askNow = Boolean(waiting && signIns.mode === "ask" && !dismissed);
  const autoImport = Boolean(waiting && signIns.mode === "always" && !importSignIns.isError);

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b p-2 select-none">
        <nav
          aria-label="Browser tabs"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => (
            <BrowserTab
              key={tab.id}
              tab={tab}
              shown={tab === shown}
              disabled={!connected}
              onPick={() => {
                if (tab === shown) return;

                // Picking the agent's own tab follows the agent again.
                if (nativeState) {
                  setPicked(pickTab(tab));

                  return;
                }

                stream.showTab(tab.id);
                select.mutate({ type: "tab", id: tab.id }, { onError: () => stream.revertTab() });
              }}
            />
          ))}
        </nav>
        <Button
          size="icon-sm"
          variant="ghost"
          title="New tab"
          aria-label="New browser tab"
          disabled={!connected}
          onClick={() => (nativeState ? openNativeTab.mutate() : select.mutate({ type: "newTab" }))}
        >
          <Add />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Browser options"
                title="Browser options"
              >
                <More />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={!usable || tabs.length < 2 || !shown}
                onClick={() => {
                  if (!shown) return;

                  if (nativeState) void nativeBridge?.closeTab(chatKey, shown.id);
                  else action.mutate({ type: "closeTab", id: shown.id });
                }}
              >
                Close tab
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Page size</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={display.fit}
                onValueChange={(fit: BrowserDisplay["fit"]) => changeDisplay({ ...display, fit })}
              >
                <DropdownMenuRadioItem value="pane">Fit pane</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="desktop">Desktop (1280×800)</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            {display.fit === "pane" && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Zoom {Math.round(display.zoom * 100)}%</DropdownMenuLabel>
                  <DropdownMenuItem
                    closeOnClick={false}
                    disabled={display.zoom === stepZoom(display.zoom, 1)}
                    onClick={() => changeDisplay({ ...display, zoom: stepZoom(display.zoom, 1) })}
                  >
                    Zoom in
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    closeOnClick={false}
                    disabled={display.zoom === stepZoom(display.zoom, -1)}
                    onClick={() => changeDisplay({ ...display, zoom: stepZoom(display.zoom, -1) })}
                  >
                    Zoom out
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    closeOnClick={false}
                    disabled={display.zoom === 1}
                    onClick={() => changeDisplay({ ...display, zoom: 1 })}
                  >
                    Actual size
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={!connected}
                onClick={() => {
                  // In the desktop app the browser's sign-ins are the import; a file is the
                  // fallback where there is no browser to read.
                  if (!desktopBridge()) {
                    file.current?.click();

                    return;
                  }

                  setImporterOpen(true);
                  void signInSource.refetch();
                }}
              >
                Import cookies
              </DropdownMenuItem>
              {source && (
                <DropdownMenuCheckboxItem
                  checked={signIns.mode === "always"}
                  onCheckedChange={(checked) =>
                    signInImportStore.set({ ...signIns, mode: checked ? "always" : "never" })
                  }
                >
                  Import in every chat
                </DropdownMenuCheckboxItem>
              )}
              <DropdownMenuItem
                disabled={!connected}
                onClick={() =>
                  nativeState
                    ? clearNativeCookies.mutate(nativeState.partition)
                    : action.mutate({ type: "clearCookies" })
                }
              >
                Clear cookies
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <form
        className="flex shrink-0 items-center gap-1 border-b p-2"
        onSubmit={(event) => {
          event.preventDefault();
          void addressForm.handleSubmit().catch(() => undefined);
        }}
      >
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Back"
          disabled={!usable}
          onClick={() =>
            nativeState ? nativeWebview()?.goBack() : action.mutate({ type: "back" })
          }
        >
          <Back />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Forward"
          disabled={!usable}
          onClick={() =>
            nativeState ? nativeWebview()?.goForward() : action.mutate({ type: "forward" })
          }
        >
          <Forward />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Reload"
          disabled={!usable}
          onClick={() =>
            nativeState ? nativeWebview()?.reload() : action.mutate({ type: "reload" })
          }
        >
          <Reload />
        </Button>
        <addressForm.Field
          name="address"
          validators={{
            onSubmit: ({ value }) =>
              addressAction(value).success ? undefined : "Enter a valid website address.",
          }}
        >
          {(field) => {
            const url = shown?.url ?? view.url;
            const address = url === "about:blank" ? "" : url;

            return (
              <Input
                aria-label="Browser address"
                aria-invalid={field.state.meta.errors.length > 0}
                title={field.state.meta.errors[0]}
                placeholder="Enter a website address"
                value={focused ? field.state.value : address}
                disabled={!usable}
                onFocus={() => {
                  field.handleChange(address);
                  setFocused(true);
                }}
                onBlur={() => {
                  field.handleBlur();
                  setFocused(false);
                }}
                onChange={(event) => field.handleChange(event.target.value)}
              />
            );
          }}
        </addressForm.Field>
      </form>
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        aria-label="Cookie JSON export"
        className="hidden"
        onChange={(event) => {
          const selected = event.target.files?.[0];

          if (selected) loadCookies.mutate(selected);
          event.target.value = "";
        }}
      />
      {importerOpen && !source && (
        <SignInNotice
          message={
            signInSource.isFetching
              ? "Looking for your browser…"
              : signInSource.isError
                ? `Couldn't read your browsers: ${signInSource.error.message}`
                : "No supported browser was found (Chrome, Arc, Brave, Edge, Vivaldi or Chromium). Import a cookie file instead?"
          }
          action="Choose a file"
          dismiss="Cancel"
          onAction={() => {
            setImporterOpen(false);
            file.current?.click();
          }}
          onDismiss={() => setImporterOpen(false)}
        />
      )}
      {source && (
        <CookieImportDialog
          open={importerOpen || askNow}
          source={source}
          savedSites={signIns.sites}
          pending={importSignIns.isPending}
          error={importSignIns.error?.message}
          onClose={() => {
            setImporterOpen(false);
            setDismissed(true);
            importSignIns.reset();
          }}
          onNever={() => {
            signInImportStore.set({ ...signIns, mode: "never" });
            setImporterOpen(false);
          }}
          onRetry={() => void signInSource.refetch()}
          onImport={(sites) =>
            importSignIns.mutate(sites, {
              onSuccess: (result) => {
                // The sites chosen here are imported into every chat's browser from now on.
                signInImportStore.set({ mode: "always", sites });
                setImporterOpen(false);
                announceImport(result);
              },
            })
          }
        />
      )}
      {autoImport && (
        <AutoImport
          key={session.sessionId}
          run={() =>
            importSignIns.mutate(signIns.sites, {
              onError: (failure) => toast.error(failure.message),
            })
          }
        />
      )}
      {cookies && (
        <div className="flex flex-col gap-2 border-b p-3">
          <p className="text-sm">
            Import {cookies.length} cookies for{" "}
            {[...new Set(cookies.map((cookie) => cookie.domain))].join(", ")}? These give this
            chat's browser access to your signed-in accounts.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              loading={action.isPending}
              onClick={() =>
                action.mutate(
                  { type: "cookies", cookies },
                  {
                    onSuccess: () => {
                      setCookies(null);
                      loadCookies.reset();
                      action.reset();
                    },
                  },
                )
              }
            >
              Import into this chat
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setCookies(null);
                loadCookies.reset();
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-sm text-destructive">
          {error.message}
        </p>
      )}
      {nativeState ? (
        <NativePage
          chat={chatKey}
          tab={shown?.id}
          interactive={usable}
          cursor={!waitingForSignin}
          display={display}
          pointer={stream}
          activity={stream}
          reveal={follow.reveal}
          onWatching={stream.watching}
        />
      ) : (
        <PageArea
          // A fresh connection starts at the default size; measuring again sends this pane's size.
          key={String(view.connected)}
          onResize={(width, height) => {
            pane.current = { width, height };
            sizePage(display);
          }}
        >
          {view.connected ? (
            <Viewport stream={stream} state={view} shownTab={shown?.id} interactive={usable} />
          ) : null}
        </PageArea>
      )}
    </>
  );
}

/**
 * One tab in the strip. The agent's tab carries a dot, which pulses as it arrives on a tab the
 * agent moved to and brings that tab into view in the strip.
 */
export function BrowserTab({
  tab,
  shown,
  disabled,
  onPick,
}: {
  tab: {
    readonly id: string;
    readonly title: string;
    readonly url: string;
    readonly agent: boolean;
  };
  shown: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const label = tabLabel(tab);

  return (
    <button
      type="button"
      className={cn(
        buttonVariants({ size: "sm", variant: shown ? "secondary" : "ghost" }),
        "max-w-40",
      )}
      title={tab.agent ? `${label} (agent is working here)` : label}
      aria-label={tab.agent ? `${label} (agent)` : undefined}
      aria-current={shown ? "page" : undefined}
      disabled={disabled}
      onClick={onPick}
    >
      {tab.agent && (
        <span
          ref={revealAgentTab}
          aria-hidden
          data-agent-tab
          className="size-1.5 shrink-0 animate-activity-tab-pulse rounded-full bg-primary"
        />
      )}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

/** Scrolls the strip to the agent's tab when its dot arrives there. Module-level, so stable. */
function revealAgentTab(dot: HTMLSpanElement | null) {
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  dot?.parentElement?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
    behavior: reduced ? "auto" : "smooth",
  });
}

/** Reports the space the page is shown in, so the remote browser lays out for exactly that. */
function PageArea({
  onResize,
  children,
}: {
  onResize: (width: number, height: number) => void;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const report = useEffectEvent(onResize);

  useMountEffect(() => {
    const node = area.current;

    if (!node) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = "";

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;

      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);

      clearTimeout(timer);
      // Wait for a divider drag to settle; every size change reflows the remote page.
      timer = setTimeout(() => {
        if (`${width}x${height}` === last) return;
        last = `${width}x${height}`;
        report(width, height);
      }, 200);
    });

    observer.observe(node);

    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  });

  return (
    <div
      ref={area}
      className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-muted/20"
    >
      {children}
    </div>
  );
}

/** Keys the pane sends as keys; characters arrive as text. */
const forwardedKeys = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "Delete",
  "End",
  "Enter",
  "Escape",
  "Home",
  "PageDown",
  "PageUp",
  "Tab",
]);

/** The character a forwarded key types. */
const keyText = new Map([
  ["Enter", "\r"],
  ["Tab", "\t"],
]);

const BUTTONS = ["left", "middle", "right"] as const;

/** Alt 1, Control 2, Meta 4, Shift 8, as the browser counts them. */
function modifiers(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}) {
  return (
    (event.altKey ? 1 : 0) |
    (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) |
    (event.shiftKey ? 8 : 0)
  );
}

/**
 * The live page (ADR 0047): frames painted to a canvas outside React, and the person's mouse,
 * wheel and keys sent straight to the browser, pointer moves batched per frame. The agent's cursor
 * is drawn on top.
 */
function Viewport({
  stream,
  state,
  shownTab,
  interactive,
}: {
  stream: BrowserStream;
  state: BrowserState;
  shownTab: string | undefined;
  interactive: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const keyboard = useRef<HTMLInputElement>(null);
  const size = state.viewport ?? { width: 1280, height: 800 };

  // The worker holds the page still during this shot; the person's clicks wait it out.
  const holding = useSyncExternalStore(
    stream.subscribeActivity,
    () => heldShot(stream.activitySnapshot(), shownTab),
    () => false,
  );

  function toPage(event: { clientX: number; clientY: number }) {
    const node = canvas.current;

    return node
      ? pagePoint({ x: event.clientX, y: event.clientY }, node.getBoundingClientRect(), size)
      : null;
  }

  function mouse(
    event: React.MouseEvent<HTMLCanvasElement>,
    kind: "pressed" | "released" | "moved",
  ) {
    if (!interactive) return;

    const point = toPage(event);

    if (!point) return;

    const button =
      kind === "moved" ? (event.buttons & 1 ? "left" : "none") : (BUTTONS[event.button] ?? "left");

    stream.input({
      type: "mouse",
      event: kind,
      ...point,
      button,
      clickCount: kind === "moved" ? 0 : Math.min(3, Math.max(1, event.detail)),
      modifiers: modifiers(event),
    });
  }

  // React's wheel handler is passive; this one keeps the pane from scrolling instead of the page.
  const wheel = useEffectEvent((event: WheelEvent) => {
    if (!interactive || event.ctrlKey) return;

    event.preventDefault();
    const point = toPage(event);

    if (!point) return;

    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 600 : 1;
    stream.input({
      type: "wheel",
      ...point,
      deltaX: event.deltaX * scale,
      deltaY: event.deltaY * scale,
    });
  });

  // The canvas is the stream's painter while it's mounted; a hidden window gets no frames. While
  // it shows, the worker hears that someone watches, so the agent's cursor and cues play.
  useMountEffect(() => {
    const node = canvas.current;
    const target = node && canvasTarget(node);

    if (!node || !target) return;

    const painter = createFramePainter(target);
    const detach = stream.attach(painter);
    const onWheel = (event: WheelEvent) => wheel(event);
    const onVisibility = () => stream.setMaxFps(document.hidden ? 0 : STREAM_MAX_FPS);

    node.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();

    const stopWatching = watchWhileVisible(stream.watching);

    return () => {
      stopWatching();
      node.removeEventListener("wheel", onWheel);
      document.removeEventListener("visibilitychange", onVisibility);
      detach();
      painter.stop();
    };
  });

  function key(event: React.KeyboardEvent<HTMLInputElement>, kind: "down" | "up") {
    const command = event.ctrlKey || event.metaKey;

    if (event.key === "Escape" && kind === "down" && !command) {
      event.preventDefault();
      keyboard.current?.blur();

      return;
    }

    // Special keys, and shortcuts such as select all or undo, go as keys.
    if (!forwardedKeys.has(event.key) && !(command && event.key.length === 1)) return;

    event.preventDefault();

    const input: ViewerInput = {
      type: "key",
      event: kind,
      key: event.key,
      code: event.code,
      modifiers: modifiers(event),
    };

    const text = kind === "down" ? keyText.get(event.key) : undefined;

    if (text) input.text = text;
    stream.input(input);
  }

  return (
    <div className="relative w-full">
      <canvas
        ref={canvas}
        aria-label={state.title || "Remote browser page"}
        className={cn(
          "block h-auto w-full select-none",
          !interactive && "cursor-not-allowed",
          interactive && holding && "cursor-progress",
        )}
        style={{ aspectRatio: `${size.width} / ${size.height}` }}
        onMouseDown={(event) => {
          keyboard.current?.focus({ preventScroll: true });
          mouse(event, "pressed");
        }}
        onMouseUp={(event) => mouse(event, "released")}
        onMouseMove={(event) => mouse(event, "moved")}
        onContextMenu={(event) => event.preventDefault()}
      />
      <ViewportActivity stream={stream} state={state} shownTab={shownTab} />
      {/* After the activity, so the agent's pointer draws over its chip. */}
      <ViewportCursor stream={stream} state={state} shownTab={shownTab} />
      {interactive && (
        <input
          ref={keyboard}
          type="password"
          autoComplete="off"
          tabIndex={-1}
          aria-label="Shared browser keyboard input. Press Escape to leave."
          className="sr-only"
          onChange={(event) => {
            const text = event.currentTarget.value;
            event.currentTarget.value = "";

            if (text) stream.input({ type: "text", text: text.slice(0, 10000) });
          }}
          onKeyDown={(event) => key(event, "down")}
          onKeyUp={(event) => key(event, "up")}
        />
      )}
    </div>
  );
}

/** The agent's cursor on its own tab, except while it waits for the person to sign in. */
function ViewportCursor({
  stream,
  state,
  shownTab,
}: {
  stream: BrowserStream;
  state: BrowserState;
  shownTab: string | undefined;
}) {
  const pointer = useSyncExternalStore(stream.subscribePointer, stream.pointerSnapshot, () => null);
  const size = state.viewport;

  if (!pointer || !size || state.signin !== null || pointer.tab !== shownTab) return null;

  return (
    <AgentCursor
      x={Math.min(1, Math.max(0, pointer.x / size.width))}
      y={Math.min(1, Math.max(0, pointer.y / size.height))}
      phase={pointer.phase}
      sequence={pointer.sequence}
      gone={pointer.gone}
    />
  );
}

/** What the agent is doing over the page (ADR 0065), from the stream's activity. */
function ViewportActivity({
  stream,
  state,
  shownTab,
}: {
  stream: BrowserStream;
  state: BrowserState;
  shownTab: string | undefined;
}) {
  const activity = useSyncExternalStore(
    stream.subscribeActivity,
    stream.activitySnapshot,
    () => null,
  );

  const preview = useSyncExternalStore(
    stream.subscribeActivity,
    stream.previewSnapshot,
    () => null,
  );

  const thumbnail = useSyncExternalStore(
    stream.subscribeActivity,
    stream.thumbnailSnapshot,
    () => null,
  );

  return (
    <PaneActivity
      activity={activity}
      shownTab={shownTab}
      waitingForSignin={state.signin !== null}
      agentTab={state.tabs.find((tab) => tab.agent)?.id}
      thumbnail={thumbnail}
      preview={preview}
      size={state.viewport}
    />
  );
}

/**
 * Whether a shot runs on the shown tab that the worker holds the page still for: a full page, or
 * evidence, which a narrow pane widens for (ADR 0065).
 */
export function heldShot(activity: AgentActivityView | null, shownTab: string | undefined) {
  return (
    activity?.kind === "shot" &&
    !activity.ended &&
    activity.tab === shownTab &&
    Boolean(activity.fullPage || activity.evidence)
  );
}

function announceImport(result: { browser: string; count: number }) {
  toast.success(`Imported ${result.count.toLocaleString()} cookies from ${result.browser}`);
}

/** Starts the import once when the pane opens on a browser without the person's sign-ins. */
function AutoImport({ run }: { run: () => void }) {
  const start = useEffectEvent(run);

  // Importing is an action against the desktop app, which this mount starts once.
  useMountEffect(() => {
    start();
  });

  return null;
}

function SignInNotice({
  message,
  action,
  dismiss = "Don't import",
  pending = false,
  onAction,
  onDismiss,
}: {
  message: string;
  action: string;
  dismiss?: string;
  pending?: boolean;
  onAction: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b px-3 py-2 select-none">
      <p className="min-w-0 flex-1 text-sm text-pretty text-muted-foreground">{message}</p>
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {dismiss}
      </Button>
      <Button size="sm" loading={pending} onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}
