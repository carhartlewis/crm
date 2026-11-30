import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { parseBrowserCookies } from "@crm/core/browser";
import { Button } from "@crm/ui/components/button";
import { Input } from "@crm/ui/components/input";
import { carbonIcon } from "@crm/ui/components/icon";
import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import arrowRight from "@carbon/icons/es/arrow--right/16.js";
import renew from "@carbon/icons/es/renew/16.js";
import close from "@carbon/icons/es/close/16.js";
import maximize from "@carbon/icons/es/maximize/16.js";
import add from "@carbon/icons/es/add/16.js";
import { browserActionOptions, browserBase, createBrowserStore } from "../../lib/browser.ts";

const Back = carbonIcon(arrowLeft),
  Forward = carbonIcon(arrowRight),
  Reload = carbonIcon(renew),
  Close = carbonIcon(close),
  Expand = carbonIcon(maximize),
  Add = carbonIcon(add);

export default function BrowserViewer({
  chatId,
  sessionId,
  onClose,
  onExpand,
}: {
  chatId: string;
  sessionId: string;
  onClose: () => void;
  onExpand: () => void;
}) {
  const base = browserBase(chatId, sessionId);
  const store = useMemo(() => createBrowserStore(base), [base]);
  const view = useSyncExternalStore(store.subscribe, store.snapshot, () => null);
  const action = useMutation(browserActionOptions(base));

  const addressForm = useForm({
    defaultValues: { address: "" },
    validationLogic: revalidateLogic(),
    onSubmit: async ({ value }) => {
      await action.mutateAsync({
        type: "navigate",
        url: /^https?:\/\//.test(value.address) ? value.address : `https://${value.address}`,
      });
    },
  });

  const typingForm = useForm({
    defaultValues: { text: "" },
    validationLogic: revalidateLogic(),
    onSubmit: async ({ value, formApi }) => {
      await action.mutateAsync({ type: "text", text: value.text });
      formApi.reset();
      action.reset();
    },
  });

  const [focused, setFocused] = useState(false);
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

  const controlling = view?.owner === "user";
  const disabled = !view?.connected || action.isPending || !controlling;
  const error = action.error ?? loadCookies.error;

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 select-none">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">Browser</span>
        <span className="text-xs text-muted-foreground">
          {view ? (controlling ? "You have control" : "Agent has control") : "Disconnected"}
          {view &&
            ` · ${view.network === "device" ? (view.networkConnected ? "Your network" : "Waiting for desktop") : "Cloud network"}`}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!view}
          loading={action.isPending}
          onClick={() => action.mutate({ type: "control", owner: controlling ? "agent" : "user" })}
        >
          {controlling ? "Return to agent" : "Take control"}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Expand browser" onClick={onExpand}>
          <Expand />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Close browser viewer" onClick={onClose}>
          <Close />
        </Button>
      </div>
      {view && (
        <>
          <nav
            aria-label="Browser tabs"
            className="flex shrink-0 items-center gap-1 overflow-auto border-b px-2 py-1"
          >
            {view.tabs.map((tab) => (
              <Button
                key={tab.id}
                size="sm"
                variant={tab.active ? "secondary" : "ghost"}
                disabled={disabled}
                className="min-w-0 max-w-48"
                onClick={() => action.mutate({ type: "tab", id: tab.id })}
              >
                <span className="truncate">{tab.title || "New tab"}</span>
              </Button>
            ))}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="New browser tab"
              disabled={disabled}
              onClick={() => action.mutate({ type: "newTab" })}
            >
              <Add />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close current browser tab"
              disabled={disabled || view.tabs.length < 2}
              onClick={() => {
                const tab = view.tabs.find((candidate) => candidate.active);

                if (tab) action.mutate({ type: "closeTab", id: tab.id });
              }}
            >
              <Close />
            </Button>
          </nav>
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
              disabled={disabled}
              onClick={() => action.mutate({ type: "back" })}
            >
              <Back />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Forward"
              disabled={disabled}
              onClick={() => action.mutate({ type: "forward" })}
            >
              <Forward />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Reload"
              disabled={disabled}
              onClick={() => action.mutate({ type: "reload" })}
            >
              <Reload />
            </Button>
            <addressForm.Field name="address">
              {(field) => (
                <Input
                  aria-label="Browser address"
                  value={focused ? field.state.value : view.url}
                  disabled={disabled}
                  onFocus={() => {
                    field.handleChange(view.url);
                    setFocused(true);
                  }}
                  onBlur={() => {
                    field.handleBlur();
                    setFocused(false);
                  }}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              )}
            </addressForm.Field>
          </form>
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => file.current?.click()}
            >
              Import cookies
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => action.mutate({ type: "clearCookies" })}
            >
              Clear cookies
            </Button>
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
          </div>
        </>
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
      {view && controlling && (
        <form
          className="flex shrink-0 items-center gap-2 border-b p-2"
          onSubmit={(event) => {
            event.preventDefault();
            void typingForm.handleSubmit().catch(() => undefined);
          }}
        >
          <typingForm.Field name="text">
            {(field) => (
              <Input
                type="password"
                autoComplete="off"
                aria-label="Text to type into the focused browser field"
                placeholder="Type into the focused field"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              />
            )}
          </typingForm.Field>
          <Button size="sm" type="submit" disabled={disabled}>
            Type
          </Button>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => action.mutate({ type: "key", key: "Tab" })}
          >
            Tab
          </Button>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => action.mutate({ type: "key", key: "Enter" })}
          >
            Enter
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-sm text-destructive">
          {error.message}
        </p>
      )}
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-muted/20">
        {view?.image ? (
          <button
            type="button"
            aria-label="Remote browser viewport; click a field, then use the typing controls"
            disabled={disabled}
            className="block w-full select-none"
            onClick={(event) => {
              if (event.detail === 0) return;
              const image = event.currentTarget.querySelector("img");

              if (!image) return;
              const rect = image.getBoundingClientRect();
              action.mutate({
                type: "click",
                x: ((event.clientX - rect.left) * image.naturalWidth) / rect.width,
                y: ((event.clientY - rect.top) * image.naturalHeight) / rect.height,
              });
            }}
          >
            <img
              src={`data:image/jpeg;base64,${view.image}`}
              alt={view.title || "Remote browser page"}
              className="block h-auto w-full"
              draggable={false}
            />
          </button>
        ) : (
          <p className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">
            Ask the agent to open a website. Its browser will appear here. If the sandbox has gone
            idle, ask the agent to reopen it.
          </p>
        )}
      </div>
      {view && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1 text-xs text-muted-foreground">
          <span>Browser runs in this chat's sandbox</span>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => action.mutate({ type: "scroll", direction: "up", amount: 500 })}
            >
              Scroll up
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => action.mutate({ type: "scroll", direction: "down", amount: 500 })}
            >
              Scroll down
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
