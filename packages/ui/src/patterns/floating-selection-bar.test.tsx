import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { escapeClearsSelection, FloatingSelectionBar } from "./floating-selection-bar";

const inside = (selector: string | null) => ({
  closest: (query: string) => (selector && query.includes(selector) ? {} : null),
});

describe("FloatingSelectionBar", () => {
  test("shows nothing while nothing is selected", () => {
    const html = renderToStaticMarkup(
      <FloatingSelectionBar count={0} onClear={() => undefined}>
        <button type="button">Pin</button>
      </FloatingSelectionBar>,
    );

    expect(html).toBe("");
  });

  test("shows the count, a clear button and the actions while items are selected", () => {
    const html = renderToStaticMarkup(
      <FloatingSelectionBar count={3} onClear={() => undefined} label="Selected chats">
        <button type="button">Add to folder</button>
      </FloatingSelectionBar>,
    );

    expect(html).toContain('aria-label="Selected chats"');
    expect(html).toContain("3 selected");
    expect(html).toContain('aria-label="Clear selection"');
    expect(html).toContain(">Add to folder<");
  });

  test("floats over its container's bottom edge, or just above its top edge when asked", () => {
    const over = renderToStaticMarkup(<FloatingSelectionBar count={1} onClear={() => undefined} />);

    const above = renderToStaticMarkup(
      <FloatingSelectionBar count={1} onClear={() => undefined} placement="above" />,
    );

    expect(over).toContain('data-placement="over"');
    expect(over).toContain("bottom-4");
    expect(above).toContain('data-placement="above"');
    expect(above).toContain("bottom-full");
    expect(above).not.toContain("bottom-4");
  });

  test("Escape clears the selection unless a menu or dialog has it, or it was handled", () => {
    expect(escapeClearsSelection({ key: "Escape", defaultPrevented: false, target: null })).toBe(
      true,
    );
    expect(
      escapeClearsSelection({
        key: "Escape",
        defaultPrevented: false,
        target: inside(null),
      }),
    ).toBe(true);
    expect(
      escapeClearsSelection({
        key: "Escape",
        defaultPrevented: false,
        target: inside('[role="menu"]'),
      }),
    ).toBe(false);
    expect(
      escapeClearsSelection({
        key: "Escape",
        defaultPrevented: false,
        target: inside('[role="dialog"]'),
      }),
    ).toBe(false);
    expect(escapeClearsSelection({ key: "Escape", defaultPrevented: true, target: null })).toBe(
      false,
    );
    expect(escapeClearsSelection({ key: "Enter", defaultPrevented: false, target: null })).toBe(
      false,
    );
  });
});
