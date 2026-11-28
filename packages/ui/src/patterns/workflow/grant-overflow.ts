// The grants line on a step card is one line (spec 8.3): chips that do not fit
// become one `+N` chip. The count comes from chip widths and the line's width,
// as plain arithmetic, so nothing measures the DOM in an effect. The card
// estimates each chip's width from its text (`chipWidth`).

/** The space between two chips, in px (`gap-1`). */
export const CHIP_GAP = 4;

/** Inner width of a step card's body: 300px less `px-3` on each side. */
export const GRANTS_LINE_WIDTH = 276;

/** Average glyph width of `text-caption` (12px Geist), in px. */
const CHAR_WIDTH = 6.4;

/** `px-1.5` on both sides. */
const CHIP_PADDING = 12;

/** `EntityLogo size="xs"` and its gap. */
const LOGO_WIDTH = 20;

/** The estimated width of a chip with this text, with or without an app logo. */
export function chipWidth(text: string, logo = false): number {
  return Math.ceil(text.length * CHAR_WIDTH) + CHIP_PADDING + (logo ? LOGO_WIDTH : 0);
}

/**
 * How many chips show, from the first, so that they and a `+N` chip for the
 * rest fit in `available`. When every chip fits, all show and no `+N` chip
 * does. At least zero chips show; then only the `+N` chip does.
 */
export function visibleChipCount(
  widths: readonly number[],
  available: number,
  gap: number = CHIP_GAP,
): number {
  const total = widths.reduce((sum, width, index) => sum + width + (index > 0 ? gap : 0), 0);

  if (total <= available) return widths.length;

  let used = 0;
  let count = 0;

  for (const [index, width] of widths.entries()) {
    const next = used + (index > 0 ? gap : 0) + width;
    const rest = widths.length - index - 1;
    const plus = chipWidth(`+${rest}`) + gap;

    if (next + plus > available) break;

    used = next;
    count = index + 1;
  }

  return count;
}
