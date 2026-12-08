import checkmark16 from "@carbon/icons/es/checkmark/16.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@comp/ui/components/command";
import { carbonIcon } from "@comp/ui/components/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@comp/ui/components/popover";
import { SelectField } from "@comp/ui/components/select-field";
import { EntityValue } from "@comp/ui/patterns/entity-sheet";
import { rankSearch } from "@comp/ui/lib/search-rank";
import { useState } from "react";
import type { Control } from "../../lib/compliance/rows.ts";

const CheckIcon = carbonIcon(checkmark16);

/** At most this many controls list while searching; the rest are a narrower query away. */
const LIMIT = 50;

/** The controls a framework maps, the ones a picker offers, by code. */
export const pickableControls = (controls: readonly Control[]) =>
  controls
    .filter((control) => control.in_scope)
    .toSorted((left, right) => left.scf_id.localeCompare(right.scf_id));

/**
 * Picks controls by code (an SCF id or a custom control's code) or name from a searchable list
 * (a policy's or a risk's controls). Ranked as ⌘K ranks, so `IAC-02` and "identity" both find it.
 */
export function ControlPicker({
  label,
  controls,
  value,
  onChange,
  field = false,
}: {
  label: string;
  controls: readonly Control[];
  value: readonly string[];
  onChange: (ids: readonly string[]) => void;
  /** In a form: drawn like an input, not a quiet property value. */
  field?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const chosen = new Set(value);

  const searchable = controls.map((control) => ({
    control,
    label: `${control.scf_id} ${control.name}`,
    section: "Controls",
    keywords: [control.scf_id.replace("-", "")],
  }));

  const shown = query.trim()
    ? rankSearch(searchable, query)
        .slice(0, LIMIT)
        .map(({ item }) => item.control)
    : [
        ...controls.filter((control) => chosen.has(control.id)),
        ...controls.filter((control) => !chosen.has(control.id)),
      ].slice(0, LIMIT);

  const names = controls
    .filter((control) => chosen.has(control.id))
    .map((control) => control.scf_id);

  const summary =
    names.length === 0 ? null : names.length <= 3 ? names.join(", ") : `${names.length} controls`;

  const toggle = (id: string) =>
    onChange(chosen.has(id) ? value.filter((entry) => entry !== id) : [...value, id]);

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
      open={open}
    >
      <PopoverTrigger
        render={
          field ? (
            <SelectField aria-label={label} placeholder="Choose controls" />
          ) : (
            <EntityValue aria-label={`Change ${label.toLowerCase()}`} menu muted={!summary} />
          )
        }
      >
        {field && !summary ? null : <span className="truncate">{summary ?? "None"}</span>}
      </PopoverTrigger>
      <PopoverContent align="start" flush>
        <Command shouldFilter={false}>
          <CommandInput
            onValueChange={setQuery}
            placeholder="Search by code or name…"
            value={query}
          />
          <CommandList>
            <CommandEmpty>No control matches.</CommandEmpty>
            <CommandGroup>
              {shown.map((control) => (
                <CommandItem
                  key={control.id}
                  onSelect={() => toggle(control.id)}
                  value={control.id}
                >
                  <span className="shrink-0 font-mono text-xs tabular-nums">{control.scf_id}</span>
                  <span className="min-w-0 truncate">{control.name}</span>
                  {chosen.has(control.id) ? (
                    <CheckIcon className="ml-auto size-4 shrink-0" />
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
