/**
 * Settings → Frameworks (spec 4.9, 6.5): the supported frameworks a workspace has not adopted,
 * in the catalog's order (the first four, then wave 2). An archived framework is not offered
 * here: Restore brings it back as it was. A custom framework (ADR 0067) is never a choice: the
 * agent creates it, and its `custom-` key never matches a catalog key. Pure, so tested.
 */
export function frameworkChoices<S extends { readonly key: string }>(
  supported: readonly S[],
  adopted: readonly { readonly key: string }[],
): readonly S[] {
  const taken = new Set(adopted.map((framework) => framework.key));

  return supported.filter((entry) => !taken.has(entry.key));
}
