import { parseAsStringLiteral } from "nuqs";

/** The People page's views: the people, and the devices they enrolled (spec 9.6). */
export const PEOPLE_VIEWS = ["people", "devices"] as const;

export type PeopleView = (typeof PEOPLE_VIEWS)[number];

/**
 * `?view=` on People, linkable and back-button safe. The people list is the default and stays
 * out of the URL; switching views is a new history entry.
 */
export const peopleViewParser = parseAsStringLiteral(PEOPLE_VIEWS)
  .withDefault("people")
  .withOptions({ history: "push", clearOnDefault: true });
