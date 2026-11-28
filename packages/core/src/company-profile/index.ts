import {
  bounds,
  fold,
  configuredOptions,
  countryCode,
  type ProfileKey,
  type ProfileRules,
} from "./settings.ts";
import cities from "./cities.json";

export {
  profileKeys,
  profileLabels,
  readProfileRules,
  countryName,
  countryCode,
  validateOptions,
  type ProfileKey,
  type ProfileRules,
} from "./settings.ts";

const cityLists: Readonly<Record<string, string>> = cities;

export function profileOptions(
  key: ProfileKey,
  rules: ProfileRules,
  country?: string | null,
): readonly string[] {
  if (key === "city") {
    const code = countryCode(country ?? "");

    if (!code || (rules.country && !rules.country.includes(code))) return [];

    return rules.city
      ? rules.city.filter((line) => line.startsWith(code + "|")).map((line) => line.slice(3))
      : (cityLists[code]?.split("\n") ?? []);
  }

  return configuredOptions(key, rules);
}

export function resolveProfile(
  key: ProfileKey,
  raw: string,
  rules: ProfileRules,
  country?: string | null,
) {
  const options = profileOptions(key, rules, country);

  if (key === "employee_count") {
    const range = bounds(raw);

    return (
      (range &&
        options.find((label) => {
          const band = bounds(label);

          return band && band[0] <= range[0] && band[1] >= range[1];
        })) ||
      undefined
    );
  }

  const value = key === "country" ? countryCode(raw) : raw;

  return value ? options.find((option) => fold(option) === fold(value)) : undefined;
}
