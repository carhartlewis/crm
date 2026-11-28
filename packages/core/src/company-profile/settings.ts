import { Schema } from "effect";
import type { FieldResult } from "../records/index.ts";
import countries from "./countries.json";

export const profileLabels = {
  industry: "Industry",
  employee_count: "Employees",
  country: "Country",
  city: "City",
} as const;

export type ProfileKey = keyof typeof profileLabels;

export type ProfileRules = Partial<Record<ProfileKey, readonly string[]>>;

export const profileKeys = [
  "industry",
  "employee_count",
  "country",
  "city",
] as const satisfies readonly ProfileKey[];

const defaultIndustries = [
  "Agriculture",
  "Construction",
  "Consumer Goods",
  "Education",
  "Energy",
  "Financial Services",
  "Government",
  "Healthcare",
  "Hospitality",
  "Insurance",
  "Manufacturing",
  "Media",
  "Nonprofit",
  "Professional Services",
  "Real Estate",
  "Retail",
  "Software",
  "Technology",
  "Telecommunications",
  "Transportation",
  "Venture Capital",
];

const defaultBands = [
  "0-1",
  "2-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1000",
  "1001-5000",
  "5001-10000",
  "10001+",
];

const countryEntries = Object.entries(countries);
export const fold = (text: string) => text.trim().normalize("NFKC").toLowerCase();
const countryAliases = new Map<string, string>([["uk", "GB"]]);

for (const [code, names] of countryEntries) {
  for (const alias of [code, ...names]) countryAliases.set(fold(alias), code);
}

export function countryCode(raw: string) {
  return countryAliases.get(fold(raw));
}

const countryNames = new Map(countryEntries.map(([code, names]) => [code, names[1]]));

export function countryName(code: string) {
  return countryNames.get(code) ?? code;
}

export function configuredOptions(key: ProfileKey, rules: ProfileRules): readonly string[] {
  const defaults = {
    industry: defaultIndustries,
    employee_count: defaultBands,
    country: countryEntries.map(([code]) => code),
    city: [],
  };

  return rules[key] ?? defaults[key];
}

export function bounds(text: string): [number, number] | null {
  const match = /^(\d+)(?:\s*[-–—]\s*(\d+)|(\+))?$/.exec(
    text.trim().replaceAll(/(?<=\d),(?=\d{3}(?:\D|$))/g, ""),
  );

  if (!match) return null;

  const min = Number(match[1]),
    max = match[3] ? Infinity : Number(match[2] ?? match[1]);

  return Number.isSafeInteger(min) && (max === Infinity || Number.isSafeInteger(max)) && max >= min
    ? [min, max]
    : null;
}

export function validateOptions(
  key: ProfileKey,
  input: readonly string[],
): FieldResult<readonly string[]> {
  const values = input.map((v) => v.trim());

  if (values.length > 1000 || values.some((v) => !v || v.length > 160 || /[\r\n]/.test(v)))
    return { ok: false, message: "Use one option per line, up to 160 characters each." };
  const options: string[] = [];
  const ranges: [number, number][] = [];

  for (const value of values) {
    let option = value;

    if (key === "country") option = countryCode(value) ?? "";

    if (key === "city") {
      const [code, name, extra] = value.split("|");
      const country = countryCode(code ?? "");

      const city = country && name?.trim() && extra === undefined && name.trim();

      option = city ? country + "|" + city : "";
    }

    if (!option || options.some((other) => fold(other) === fold(option)))
      return {
        ok: false,
        message: "Choose valid, distinct " + profileLabels[key].toLowerCase() + " options.",
      };

    if (key === "employee_count") {
      const range = bounds(option);

      if (!range || ranges.some(([a, b]) => a <= range[1] && b >= range[0]))
        return {
          ok: false,
          message: "Use non-overlapping whole-number bands such as 1-10 or 501+.",
        };
      ranges.push(range);
    }

    options.push(option);
  }

  return { ok: true, value: options };
}

const Options = Schema.optionalKey(Schema.Array(Schema.String));

const decodeProfileRules = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ industry: Options, employee_count: Options, country: Options, city: Options }),
  ),
);

export function readProfileRules(raw?: string | null): ProfileRules {
  return raw ? { ...decodeProfileRules(raw) } : {};
}
