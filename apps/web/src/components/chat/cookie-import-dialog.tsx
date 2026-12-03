import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import arrowRight from "@carbon/icons/es/arrow--right/16.js";
import checkmarkOutline from "@carbon/icons/es/checkmark--outline/16.js";
import search from "@carbon/icons/es/search/16.js";
import { Button } from "@comp/ui/components/button";
import { Checkbox } from "@comp/ui/components/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@comp/ui/components/dialog";
import { carbonIcon } from "@comp/ui/components/icon";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@comp/ui/components/input-group";
import { desktopBridge } from "@comp/core/desktop";
import { signInSitesOptions } from "../../lib/browser.ts";
import { AppIcon } from "../brand.tsx";

const Arrow = carbonIcon(arrowRight),
  Check = carbonIcon(checkmarkOutline),
  Search = carbonIcon(search);

const PROMISES = [
  "Cookies only. Passwords aren't imported.",
  "You choose the sites.",
  "Only your chats' private browsers get them.",
];

/**
 * Asks to bring the person's browser cookies into the chat browser, as Claude does: one card
 * that says what is imported, then the sites to import. The desktop does the import.
 */
export function CookieImportDialog({
  open,
  source,
  savedSites,
  pending,
  error,
  onClose,
  onNever,
  onImport,
  onRetry,
}: {
  open: boolean;
  source: { readonly name: string; readonly icons: readonly string[]; readonly blocked: boolean };
  /** The sites chosen last time; null selects every site. */
  savedSites: readonly string[] | null;
  pending: boolean;
  error: string | undefined;
  onClose: () => void;
  onNever: () => void;
  onImport: (sites: string[] | null) => void;
  /** Looks for the browser again, after the person allows access in System Settings. */
  onRetry: () => void;
}) {
  const [step, setStep] = useState<"intro" | "sites">("intro");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        onClose();
        setStep("intro");
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        {step === "intro" ? (
          <div className="flex flex-col gap-6 p-2">
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex items-center gap-2" aria-hidden>
                {source.icons.length > 0 && (
                  <>
                    <div className="flex items-center -space-x-2">
                      {source.icons.map((icon) => (
                        <img key={icon} src={icon} alt="" className="size-12" draggable={false} />
                      ))}
                    </div>
                    <Arrow className="shrink-0 text-muted-foreground" />
                  </>
                )}
                <AppIcon className="shrink-0" />
              </div>
              <DialogTitle size="lg">Stay signed in to your sites</DialogTitle>
              <DialogDescription>
                Import cookies from {source.name} so your sites open already signed in, here and in
                every chat's browser.
              </DialogDescription>
            </div>
            {source.blocked ? (
              <p className="rounded-lg bg-muted px-3 py-2.5 text-sm text-pretty">
                macOS keeps {source.name}'s data private until you allow it. Turn on Full Disk
                Access for Comp AI in System Settings, reopen the app, then try again.
              </p>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {PROMISES.map((promise) => (
                  <li key={promise} className="flex items-center gap-2.5 text-sm">
                    <Check className="shrink-0 text-muted-foreground" />
                    {promise}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <Button variant="link" className="mr-auto" onClick={onNever}>
                Don't show again
              </Button>
              {source.blocked ? (
                <>
                  <Button variant="outline" onClick={onRetry}>
                    Try again
                  </Button>
                  <Button onClick={() => desktopBridge()?.openPrivacySettings()}>
                    Open System Settings
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="outline" onClick={onClose}>
                    Not now
                  </Button>
                  <Button onClick={() => setStep("sites")}>Import cookies</Button>
                </>
              )}
            </div>
          </div>
        ) : (
          <SiteStep
            browser={source.name}
            savedSites={savedSites}
            pending={pending}
            error={error}
            onBack={() => setStep("intro")}
            onImport={onImport}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SiteStep({
  browser,
  savedSites,
  pending,
  error,
  onBack,
  onImport,
}: {
  browser: string;
  savedSites: readonly string[] | null;
  pending: boolean;
  error: string | undefined;
  onBack: () => void;
  onImport: (sites: string[] | null) => void;
}) {
  const sites = useQuery(signInSitesOptions);

  // Null means every site, including ones the browser gains later.
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(
    savedSites ? new Set(savedSites) : null,
  );

  const [query, setQuery] = useState("");
  const all = sites.data ?? [];
  const isChosen = (site: string) => chosen === null || chosen.has(site);
  const count = chosen === null ? all.length : all.filter((row) => chosen.has(row.site)).length;
  const needle = query.trim().toLowerCase();
  const shown = needle ? all.filter((row) => row.site.includes(needle)) : all;

  function toggle(site: string, checked: boolean) {
    const next = new Set(chosen ?? all.map((row) => row.site));

    if (checked) next.add(site);
    else next.delete(site);

    setChosen(next.size === all.length ? null : next);
  }

  return (
    <div className="flex flex-col gap-6 p-2">
      <div className="flex flex-col gap-1.5">
        <DialogTitle size="lg">Choose sites</DialogTitle>
        <DialogDescription>
          {sites.isPending
            ? `Reading ${browser}'s sites…`
            : `${count.toLocaleString()} of ${all.length.toLocaleString()} sites selected.`}
        </DialogDescription>
      </div>
      <div className="flex flex-col gap-2">
        <InputGroup>
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search sites"
            placeholder="Search sites"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
        <ul className="-mx-2 max-h-72 overflow-y-auto overscroll-contain">
          {shown.map((row) => (
            <li key={row.site}>
              <label className="flex cursor-default items-center gap-3 rounded-md px-2 py-1.5 select-none hover:bg-muted">
                <Checkbox
                  checked={isChosen(row.site)}
                  onCheckedChange={(checked) => toggle(row.site, checked)}
                />
                <span className="min-w-0 flex-1 truncate text-sm select-text">{row.site}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {row.count}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {sites.isError && (
          <p role="alert" className="text-sm text-destructive">
            Couldn't read {browser}'s sites. Try again.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-pretty text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="link"
          className="mr-auto"
          disabled={!all.length}
          onClick={() => setChosen(count === all.length ? new Set() : null)}
        >
          {count === all.length ? "Select none" : "Select all"}
        </Button>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button
          loading={pending}
          disabled={!count || sites.isPending}
          onClick={() => onImport(chosen === null ? null : [...chosen])}
        >
          Import {count === 1 ? "1 site" : `${count.toLocaleString()} sites`}
        </Button>
      </div>
    </div>
  );
}
