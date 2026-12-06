import { TrustCenterContent } from "@comp/core/api";
import { Schema } from "effect";

/**
 * What a trust center shows (spec 9.7): the content `content-pg.ts` reads from current rows, as
 * the live site stores it and as `trust-claims` compares it.
 */

/** The stored content of a published site; none when it does not decode. */
export const decodeTrustContent = Schema.decodeUnknownOption(TrustCenterContent);

/** Whether publishing `next` would change a site that shows `live`; jsonb's key order does not count. */
export const sameTrustContent = Schema.toEquivalence(TrustCenterContent);

/** Whether the live content shows the control under the framework: a claim the site makes. */
export function shows(live: TrustCenterContent, frameworkId: string, controlId: string) {
  return live.frameworks.some(
    (framework) =>
      framework.framework_id === frameworkId &&
      framework.controls.some((control) => control.control_id === controlId),
  );
}
