export type FitRowsLayout = {
  height: number;
  headerHeight: number;
  rowHeight: number;
  footerHeight: number;
};

export function fitRowCount({
  height,
  headerHeight,
  rowHeight,
  footerHeight,
}: FitRowsLayout): number {
  return Math.max(1, Math.floor((height - headerHeight - footerHeight) / rowHeight));
}

/** The tallest row and pager measured at one width of the table's box. */
export type FitRowsTallest = { width: number; rowHeight: number; footerHeight: number };

/**
 * Keeps the tallest row and pager measured at this width (0: none on the page). Rows that wrap
 * have different heights, so a page sized by its own rows takes one more row when its rows are
 * short, then one less when that row is tall, without end. Sizes only grow, so the page size
 * settles. A new width starts again: rows wrap differently there.
 */
export function rememberTallest(
  previous: FitRowsTallest | null,
  width: number,
  measured: { rowHeight: number; footerHeight: number },
): FitRowsTallest {
  const kept = previous?.width === width ? previous : null;

  return {
    width,
    rowHeight: Math.max(measured.rowHeight, kept?.rowHeight ?? 0),
    footerHeight: Math.max(measured.footerHeight, kept?.footerHeight ?? 0),
  };
}
