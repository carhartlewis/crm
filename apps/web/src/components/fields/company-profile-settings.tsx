import { useWorkspaceMembers } from "../../lib/workspace-directory.ts";
import {
  profileKeys,
  profileLabels,
  configuredOptions,
  validateOptions,
  countryName,
  type ProfileKey,
  type ProfileRules,
} from "@comp/core/company-profile/settings";
import { Button } from "@comp/ui/components/button";
import { Input } from "@comp/ui/components/input";
import { Field, FieldError, FieldLabel } from "@comp/ui/components/field";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
  AdaptiveSheetDescription,
  AdaptiveSheetFooter,
} from "@comp/ui/patterns/adaptive-sheet";
import close16 from "@carbon/icons/es/close/16.js";
import add16 from "@carbon/icons/es/add/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { parseAsStringEnum, useQueryState } from "nuqs";
import { useMutation } from "@tanstack/react-query";
import { useForm, revalidateLogic } from "@tanstack/react-form";
import { useState } from "react";
import { toast } from "sonner";
import { useProfileRules, profileMutation } from "../../lib/company-profile.ts";
import { SearchDetail } from "../records/detail-fields.tsx";

const RemoveIcon = carbonIcon(close16);
const AddIcon = carbonIcon(add16);

const countries = configuredOptions("country", {})
  .map((code) => ({ value: code, label: countryName(code) }))
  .toSorted((a, b) => a.label.localeCompare(b.label));

function optionLabel(column: ProfileKey, value: string) {
  if (column === "country") return countryName(value);

  if (column === "city") {
    const [code, city] = value.split("|");

    return city + ", " + countryName(code ?? "");
  }

  return value;
}

function OptionForm({
  column,
  original,
  options,
  pending,
  onCancel,
  onSave,
}: {
  column: ProfileKey;
  original: string | null;
  options: readonly string[];
  pending: boolean;
  onCancel: () => void;
  onSave: (options: readonly string[], rename?: { from: string; to: string }) => void;
}) {
  const city = column === "city";

  const replace = (next: string) =>
    original === null
      ? [...options, next]
      : options.map((option) => (option === original ? next : option));

  const form = useForm({
    defaultValues: {
      value: city ? (original?.split("|")[1] ?? "") : (original ?? ""),
      country: city ? (original?.split("|")[0] ?? "") : "",
    },
    validationLogic: revalidateLogic(),
    validators: {
      onDynamic: ({ value }) => {
        if (!value.value.trim()) return "Enter an option.";

        if (city && !value.country) return "Choose a country.";

        const checked = validateOptions(
          column,
          replace(city ? value.country + "|" + value.value : value.value),
        );

        return checked.ok ? undefined : checked.message;
      },
    },
    onSubmit: ({ value }) => {
      const next = city ? value.country + "|" + value.value.trim() : value.value.trim();
      onSave(
        replace(next),
        column === "industry" && original !== null && original !== next
          ? { from: original, to: next }
          : undefined,
      );
    },
  });

  return (
    <form
      className="flex flex-col gap-3 border-b pb-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      {city ? (
        <form.Field name="country">
          {(field) => (
            <Field>
              <FieldLabel>Country</FieldLabel>
              <SearchDetail
                field
                label="Country"
                value={field.state.value}
                placeholder="Search countries"
                options={countries}
                onSave={(v) => field.handleChange(v ?? "")}
              />
            </Field>
          )}
        </form.Field>
      ) : null}
      <form.Field name="value">
        {(field) => (
          <Field>
            <FieldLabel htmlFor="profile-option">
              {original === null ? "New option" : "Edit option"}
            </FieldLabel>
            {column === "country" ? (
              <SearchDetail
                field
                label="Country"
                placeholder="Search countries"
                value={field.state.value}
                options={countries}
                onSave={(v) => field.handleChange(v ?? "")}
              />
            ) : (
              <Input
                id="profile-option"
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder={
                  column === "employee_count" ? "e.g. 11-50" : city ? "City name" : "Industry name"
                }
              />
            )}
          </Field>
        )}
      </form.Field>
      <form.Subscribe selector={(state) => state.errors}>
        {(errors) => <FieldError>{errors.join(" ")}</FieldError>}
      </form.Subscribe>
      <div className="flex gap-2">
        <Button size="sm" type="submit" loading={pending}>
          Save option
        </Button>
        <Button size="sm" variant="ghost" type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ProfileEditor({
  column,
  rules,
  workspaceId,
  close,
}: {
  column: ProfileKey;
  rules: ProfileRules;
  workspaceId: string;
  close: () => void;
}) {
  const [query, setQuery] = useState("");

  const [entry, setEntry] = useState<{
    original: string | null;
    previous: readonly string[] | null;
    options: readonly string[];
  } | null>(null);

  const previous = rules[column] ?? null;
  const options = configuredOptions(column, rules);
  const start = (original: string | null) => setEntry({ original, previous, options });

  const save = useMutation({
    ...profileMutation(workspaceId),
    onError: (error) => toast.error(error.message),
    onSuccess: () => setEntry(null),
  });

  const filtered = options.filter((option) =>
    (optionLabel(column, option) + " " + option).toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <AdaptiveSheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <AdaptiveSheetContent>
        <AdaptiveSheetHeader>
          <AdaptiveSheetTitle>{profileLabels[column]}</AdaptiveSheetTitle>
          <AdaptiveSheetDescription>
            {column === "city" && previous === null
              ? "All cities are available. Add a city to restrict the list."
              : options.length + " allowed options"}
          </AdaptiveSheetDescription>
        </AdaptiveSheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4">
          {entry ? (
            <OptionForm
              key={entry.original ?? "new-option"}
              column={column}
              original={entry.original}
              options={entry.options}
              pending={save.isPending}
              onCancel={() => setEntry(null)}
              onSave={(updated, rename) => {
                const edit = { key: column, previous: entry.previous, options: updated };
                save.mutate(rename ? { ...edit, rename } : edit);
              }}
            />
          ) : (
            <div className="flex items-center gap-2">
              <Input
                aria-label="Search options"
                placeholder="Search options…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={save.isPending}
                onClick={() => start(null)}
              >
                <AddIcon />
                Add option
              </Button>
            </div>
          )}
          <ul className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
            {filtered.map((option) => (
              <li key={option} className="group flex min-h-11 items-center gap-2">
                <button
                  type="button"
                  disabled={save.isPending || entry !== null}
                  aria-label={"Edit " + optionLabel(column, option)}
                  className="min-w-0 flex-1 truncate py-2 text-left hover:underline focus-visible:underline"
                  onClick={() => start(option)}
                >
                  {optionLabel(column, option)}
                </button>
                <div className="opacity-100 pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={"Remove " + optionLabel(column, option)}
                    disabled={save.isPending || entry !== null}
                    onClick={() =>
                      save.mutate({
                        key: column,
                        previous,
                        options: options.filter((item) => item !== option),
                      })
                    }
                  >
                    <RemoveIcon />
                  </Button>
                </div>
              </li>
            ))}
            {!filtered.length && (options.length > 0 || previous !== null) ? (
              <li className="py-3 text-sm text-muted-foreground">
                {options.length ? "No matching options." : "No allowed options."}
              </li>
            ) : null}
          </ul>
        </div>
        <AdaptiveSheetFooter>
          <div className="flex items-center justify-between gap-3">
            <Button
              size="sm"
              variant="ghost"
              disabled={previous === null || save.isPending || entry !== null}
              onClick={() => save.mutate({ key: column, previous, options: null })}
            >
              Restore defaults
            </Button>
            <Button size="sm" variant="outline" onClick={close}>
              Done
            </Button>
          </div>
        </AdaptiveSheetFooter>
      </AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}

export function CompanyProfileSettings({
  workspaceId,
  userId,
}: {
  workspaceId: string;
  userId: string;
}) {
  const rules = useProfileRules(workspaceId);
  const members = useWorkspaceMembers(workspaceId);
  const role = members.find((member) => member.userId === userId)?.role;

  const [editing, setEditing] = useQueryState(
    "standardField",
    parseAsStringEnum<ProfileKey>([...profileKeys]),
  );

  return (
    <>
      <ul className="divide-y">
        {profileKeys.map((key) => (
          <li key={key} className="flex min-h-12 items-center gap-4">
            <span className="min-w-0 flex-1 truncate">{profileLabels[key]}</span>
            <span className="text-sm text-muted-foreground">
              {key === "city" && !rules.city
                ? "Cities by country"
                : (rules[key]?.length ?? configuredOptions(key, {}).length) + " options"}
            </span>
            {role === "admin" || role === "owner" ? (
              <Button
                size="sm"
                variant="outline"
                className="w-16"
                aria-label={"Edit " + profileLabels[key] + " options"}
                onClick={() => setEditing(key)}
              >
                Edit
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {editing ? (
        <ProfileEditor
          key={editing}
          column={editing}
          workspaceId={workspaceId}
          rules={rules}
          close={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
