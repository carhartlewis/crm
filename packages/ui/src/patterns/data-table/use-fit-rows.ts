import { useCallback, useState } from "react";
import { type FitRowsLayout, type FitRowsTallest, fitRowCount, rememberTallest } from "./fit-rows";

const DEFAULT_LAYOUT = {
  headerHeight: 46,
  rowHeight: 48,
  footerHeight: 44,
} as const;

function heightOf(element: Element | null | undefined) {
  return element?.getBoundingClientRect().height ?? 0;
}

/** What the box shows now. A row or pager height of 0 means the page has none. */
function measureLayout(box: HTMLElement): FitRowsLayout {
  const table = box.firstElementChild;
  const frame = table?.querySelector("section");
  const rows = frame ? [...frame.querySelectorAll("tbody tr")] : [];
  const pager = table?.querySelector("[data-slot=table-pagination]");
  const gap = table ? Number.parseFloat(getComputedStyle(table).rowGap) : 0;
  const rowHeight = Math.max(0, ...rows.map(heightOf));

  return {
    height: box.clientHeight,
    headerHeight:
      frame && rowHeight > 0
        ? heightOf(frame) - rows.reduce((height, row) => height + heightOf(row), 0)
        : DEFAULT_LAYOUT.headerHeight,
    rowHeight,
    footerHeight: pager ? heightOf(pager) + (Number.isNaN(gap) ? 0 : gap) : 0,
  };
}

export function useFitRows(fallback: number) {
  const [rows, setRows] = useState<number | null>(null);

  const ref = useCallback((box: HTMLElement | null) => {
    if (!box) return;

    const observer = new ResizeObserver(() => measure());
    let tallest: FitRowsTallest | null = null;

    function measure() {
      if (!box) return;

      const table = box.firstElementChild;

      if (table) observer.observe(table);

      const layout = measureLayout(box);

      tallest = rememberTallest(tallest, box.clientWidth, layout);

      setRows(
        fitRowCount({
          ...layout,
          rowHeight: tallest.rowHeight || DEFAULT_LAYOUT.rowHeight,
          footerHeight: tallest.footerHeight || DEFAULT_LAYOUT.footerHeight,
        }),
      );
    }

    observer.observe(box);
    measure();

    return () => observer.disconnect();
  }, []);

  return { ref, rows: rows ?? fallback };
}
