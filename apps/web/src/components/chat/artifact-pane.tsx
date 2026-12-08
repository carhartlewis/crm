import { PanelBoundary } from "../workflows/panel-boundary.tsx";
import { ArtifactStatus } from "./artifact-status.tsx";
import type { EveMessage } from "eve/client";
import { parseAsBoolean, parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { Suspense, type ReactNode, useRef, useState, useMemo } from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@comp/ui/components/dropdown-menu";
import { Button } from "@comp/ui/components/button";
import { preloadable } from "@comp/ui/lib/preloadable";
import { whenIdle } from "@comp/ui/lib/when-idle";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { ArtifactDivider, savedChatWidth } from "./artifact-divider.tsx";
import { ArtifactContext, type ArtifactReference } from "./artifact-context.ts";
import { carbonIcon } from "@comp/ui/components/icon";
import earth from "@carbon/icons/es/earth/16.js";
import close from "@carbon/icons/es/close/16.js";
import expand from "@carbon/icons/es/maximize/16.js";
import shrink from "@carbon/icons/es/minimize/16.js";
import documentIcon from "@carbon/icons/es/document/16.js";
import { publishedArtifact } from "./artifact.ts";

const Browser = carbonIcon(earth);

const Close = carbonIcon(close),
  Expand = carbonIcon(expand),
  Shrink = carbonIcon(shrink),
  File = carbonIcon(documentIcon);

const BrowserViewer = preloadable(() => import("./browser-viewer.tsx"));

const Preview = preloadable(async () => {
  const module = await import("./browser-viewer.tsx");

  return { default: module.BrowserPreview };
});

const Viewer = preloadable(() => import("./artifact-viewer.tsx"));

const params = {
  artifact: parseAsString,
  browser: parseAsBoolean.withDefault(false),
  artifactPage: parseAsInteger.withDefault(1),
  expanded: parseAsBoolean.withDefault(false),
};

export function BrowserButton() {
  const [open, set] = useQueryStates(params, { history: "push" });

  return (
    <Button
      size="icon-sm"
      variant={open.browser ? "secondary" : "ghost"}
      aria-label="Browser"
      aria-pressed={open.browser}
      title="Browser"
      onPointerEnter={() => void BrowserViewer.preload()}
      onFocus={() => void BrowserViewer.preload()}
      onClick={() =>
        void set({ browser: open.browser ? null : true, artifact: null, expanded: null })
      }
    >
      <Browser />
    </Button>
  );
}

/** Opens the browser pane when the agent starts browsing, once per turn, without a history entry. */
export function useAutoOpenBrowser() {
  const [, set] = useQueryStates(params);
  const opened = useRef(new Set<string>());

  return (turn: string) => {
    if (opened.current.has(turn)) return;
    opened.current.add(turn);
    void BrowserViewer.preload();
    void set({ browser: true, artifact: null, expanded: null }, { history: "replace" });
  };
}

export function ArtifactButton({ path, title }: { path: string; title: string }) {
  const [, set] = useQueryStates(params, { history: "push" });

  return (
    <Button
      className="max-w-full self-start"
      variant="outline"
      onPointerEnter={() => void Viewer.preload()}
      onFocus={() => void Viewer.preload()}
      onClick={() => void set({ artifact: path, artifactPage: null, browser: null })}
    >
      <File />
      <span className="truncate">{title}</span>
    </Button>
  );
}

function useComposerContext(
  id: string | undefined,
  path: string | undefined,
  title: string | undefined,
  page: number,
  attached: ArtifactReference | null,
  attach: (reference: ArtifactReference | null) => void,
) {
  return useMemo(
    () => ({
      active: id && path && title ? { title, path, revision: id, page, quote: "" } : null,
      attached,
      clear: () => attach(null),
    }),
    [id, path, title, page, attached, attach],
  );
}

function filesIn(messages: readonly EveMessage[], open: boolean) {
  const files = new Map<string, NonNullable<ReturnType<typeof publishedArtifact>>>();

  if (open)
    for (const message of messages)
      for (const part of message.parts) {
        const file = publishedArtifact(part);

        if (file) files.set(file.path, file);
      }

  return files;
}

type BrowserSession = { chatId: string; sessionId: string };

type MessagePart = EveMessage["parts"][number];

function isCompletedBrowserCall(part: MessagePart): part is Extract<MessagePart, { type: "tool" }> {
  return part.type === "tool" && part.name === "browser" && part.state === "completed";
}

/** The latest finished browser call and the message it belongs to, where its preview shows. */
export function lastBrowserCall(messages: readonly EveMessage[]) {
  const message = messages.findLast((candidate) => candidate.parts.some(isCompletedBrowserCall));
  const call = message?.parts.findLast(isCompletedBrowserCall);

  return message && call ? { messageId: message.id, callId: call.callId } : undefined;
}

export function BrowserActivityPreview({
  session,
  callId,
}: {
  session: BrowserSession;
  callId: string;
}) {
  const [state, set] = useQueryStates(params, { history: "push" });

  if (state.browser || state.artifact) return null;

  return (
    <Suspense fallback={null}>
      <Preview
        session={session}
        callId={callId}
        onOpen={() => void set({ browser: true, artifact: null, expanded: null })}
      />
    </Suspense>
  );
}

/**
 * The chat beside its open artifact or browser. `readOnly`, for a reader of a shared chat (ADR
 * 0066), keeps opening, paging, zooming and downloading artifacts, but nothing that asks the
 * agent: no Comment in chat, no Alt+M, and no artifact handed to a composer.
 */
export function ArtifactPane({
  brand,
  browserSession,
  allowBrowser = false,
  readOnly = false,
  messages,
  children,
}: {
  brand?: { name: string; logo: string | null } | undefined;
  allowBrowser?: boolean;
  browserSession?: BrowserSession;
  readOnly?: boolean;
  messages: readonly EveMessage[];
  children: ReactNode;
}) {
  const [state, set] = useQueryStates(params, { history: "push" });
  useMountEffect(() => whenIdle(() => void Viewer.preload()));

  // The URL normally restores the pane. A renderer refresh can beat nuqs' queued URL write.
  useMountEffect(() => {
    const chatId = browserSession?.chatId;
    const saved = sessionStorage.getItem("comp:browser-on-reload");
    sessionStorage.removeItem("comp:browser-on-reload");

    if (saved && saved === chatId && !state.browser && !state.artifact)
      void set({ browser: true }, { history: "replace" });

    // Read from the URL as the page goes away: the pane's state then, not at mount.
    const onPageHide = () => {
      const open = new URLSearchParams(window.location.search).get("browser") === "true";

      if (open && chatId) sessionStorage.setItem("comp:browser-on-reload", chatId);
      else sessionStorage.removeItem("comp:browser-on-reload");
    };

    window.addEventListener("pagehide", onPageHide);

    return () => window.removeEventListener("pagehide", onPageHide);
  });

  const files = filesIn(messages, state.artifact !== null);
  const active = files.get(state.artifact ?? "");
  const browserOpen = state.browser && (allowBrowser || browserSession !== undefined);
  const expanded = !browserOpen && state.expanded;
  const paneOpen = active !== undefined || browserOpen;
  const [attached, attach] = useState<ArtifactReference | null>(null);
  const [chatWidth, setChatWidth] = useState(savedChatWidth);
  const chat = useRef<HTMLDivElement>(null);

  const context = useComposerContext(
    active?.id,
    active?.path,
    active?.title,
    state.artifactPage,
    attached,
    attach,
  );

  const current = context.active;

  function comment(quote: string, page: number) {
    if (!current) return;
    attach({ ...current, quote, page });

    if (!chat.current?.getClientRects().length)
      void set({ artifact: null, expanded: null, artifactPage: null });
    requestAnimationFrame(() =>
      chat.current?.querySelector<HTMLElement>("[data-chat-editor]")?.focus(),
    );
  }

  return (
    <ArtifactContext.Provider value={readOnly ? null : context}>
      <div className="@container/split flex min-h-0 min-w-0 flex-1">
        <div
          className={
            browserOpen
              ? "flex min-h-0 min-w-0 flex-1 flex-col @3xl/split:flex-row"
              : "flex min-h-0 min-w-0 flex-1"
          }
        >
          <div
            data-slot="artifact-chat"
            ref={chat}
            data-file-open={paneOpen ? "" : undefined}
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && event.propertyName === "flex-basis")
                event.currentTarget.removeAttribute("data-settling");
            }}
            style={paneOpen ? { flex: `0 0 ${chatWidth}%` } : undefined}
            className={
              paneOpen && expanded
                ? "hidden"
                : browserOpen
                  ? "flex min-h-0 min-w-0 flex-1 flex-col"
                  : paneOpen
                    ? "hidden min-h-0 min-w-0 flex-1 flex-col @3xl/split:flex"
                    : "flex min-h-0 min-w-0 flex-1 flex-col"
            }
          >
            {children}
          </div>
          {paneOpen && (
            <aside
              aria-label={browserOpen ? "Browser viewer" : "Artifact viewer"}
              className="@container/artifact relative mx-4 my-4 flex min-h-0 min-w-0 flex-1 flex-col @3xl/split:ms-0 data-resizing-artifact:cursor-col-resize data-resizing-artifact:select-none"
            >
              <ArtifactDivider
                chat={chat}
                width={chatWidth}
                save={setChatWidth}
                expanded={expanded}
                resizableOnly={browserOpen}
                onExpand={(next) => void set({ expanded: next || null }, { history: "replace" })}
              />
              <div
                data-slot="artifact-frame"
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background text-foreground"
              >
                {browserOpen ? (
                  <PanelBoundary
                    resetKey={browserSession?.sessionId ?? "local"}
                    what="this browser"
                  >
                    <Suspense fallback={<ArtifactStatus message="Opening browser…" />}>
                      <BrowserViewer key={browserSession?.sessionId} session={browserSession} />
                    </Suspense>
                  </PanelBoundary>
                ) : active ? (
                  <PanelBoundary resetKey={active.id} what="this preview">
                    <Suspense
                      fallback={
                        <>
                          <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-muted/30 px-3 text-sm font-medium">
                            <File />
                            <span className="truncate">{active.title}</span>
                          </div>
                          <ArtifactStatus />
                        </>
                      }
                    >
                      <Viewer
                        key={JSON.stringify([active.id, brand?.logo])}
                        brand={brand}
                        artifact={active}
                        page={state.artifactPage}
                        onPage={(page) => void set({ artifactPage: page }, { history: "replace" })}
                        onClose={() =>
                          void set({ artifact: null, artifactPage: null, expanded: null })
                        }
                        onComment={readOnly ? undefined : comment}
                        tabs={
                          <>
                            <div
                              className={
                                files.size > 1
                                  ? "flex min-w-0 flex-1 items-center gap-2 px-1 @xl/artifact:hidden"
                                  : "flex min-w-0 flex-1 items-center gap-2 px-1"
                              }
                            >
                              <File />
                              {files.size > 1 ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    render={
                                      <Button
                                        className="min-w-0"
                                        variant="ghost"
                                        size="sm"
                                        aria-label="Choose artifact"
                                      >
                                        <span className="truncate">{active.title}</span>
                                      </Button>
                                    }
                                  />
                                  <DropdownMenuContent align="start">
                                    <DropdownMenuRadioGroup
                                      value={active.path}
                                      onValueChange={(path) =>
                                        void set({
                                          artifact: path,
                                          artifactPage: null,
                                          browser: null,
                                        })
                                      }
                                    >
                                      {Array.from(files.values(), (file) => (
                                        <DropdownMenuRadioItem key={file.path} value={file.path}>
                                          {file.title}
                                        </DropdownMenuRadioItem>
                                      ))}
                                    </DropdownMenuRadioGroup>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : (
                                <span className="truncate text-sm font-medium" title={active.title}>
                                  {active.title}
                                </span>
                              )}
                            </div>
                            <nav
                              aria-label="Artifact files"
                              className={
                                files.size > 1
                                  ? "hidden min-w-0 flex-1 items-center gap-1 overflow-auto @xl/artifact:flex"
                                  : "hidden"
                              }
                            >
                              {Array.from(files.values(), (file) => (
                                <Button
                                  key={file.path}
                                  size="sm"
                                  variant={file.path === active.path ? "secondary" : "ghost"}
                                  aria-current={file.path === active.path ? "page" : undefined}
                                  title={file.title}
                                  className="min-w-0 max-w-64 shrink"
                                  onClick={() =>
                                    void set({ artifact: file.path, artifactPage: null })
                                  }
                                >
                                  <File />
                                  <span className="truncate">{file.title}</span>
                                </Button>
                              ))}
                            </nav>
                          </>
                        }
                        controls={
                          <>
                            <div className="hidden @3xl/split:block">
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                title={state.expanded ? "Show chat" : "Expand viewer"}
                                aria-label={state.expanded ? "Show chat" : "Expand viewer"}
                                onClick={() => void set({ expanded: !state.expanded })}
                              >
                                {state.expanded ? <Shrink /> : <Expand />}
                              </Button>
                            </div>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              title="Close viewer (Esc)"
                              aria-label="Close viewer"
                              onClick={() =>
                                void set({ artifact: null, artifactPage: null, expanded: null })
                              }
                            >
                              <Close />
                            </Button>
                          </>
                        }
                      />
                    </Suspense>
                  </PanelBoundary>
                ) : null}
              </div>
            </aside>
          )}
        </div>
      </div>
    </ArtifactContext.Provider>
  );
}
