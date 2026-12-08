import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BorderBeam } from "@comp/ui/components/border-beam";
import { ThemeProvider } from "@comp/ui/components/theme-provider";

function render(busy: boolean) {
  return renderToStaticMarkup(
    <ThemeProvider>
      <BorderBeam active busy={busy}>
        <div className="rounded-xl">Composer</div>
      </BorderBeam>
    </ThemeProvider>,
  );
}

describe("BorderBeam", () => {
  test("a busy beam grows its stroke and pulses every layer", () => {
    const html = render(true);

    expect(html).toContain("data-busy");
    expect(html).toContain("padding: 2.25px");
    expect(html).toMatch(/animation: beam-busy-pulse-\S+ 1\.6s/);
    // The instance id replaces every placeholder.
    expect(html).not.toContain("{id}");
  });

  test("an idle beam keeps the library's 1px stroke and doesn't pulse", () => {
    const html = render(false);

    expect(html).not.toContain("data-busy");
    expect(html).not.toContain("beam-busy-pulse");
  });
});
