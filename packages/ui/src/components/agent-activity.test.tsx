import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentActivity } from "@comp/ui/components/agent-activity";
import type {
  AgentActivityView,
  AgentPageSize,
  AgentShotPreview,
  AgentThumbnail,
} from "@comp/ui/components/agent-activity-view";
import { AgentCursor, cursorLife } from "@comp/ui/components/agent-cursor";

function view(overrides: Partial<AgentActivityView> = {}): AgentActivityView {
  return {
    key: "run:1",
    chipKey: "run:1",
    kind: "shot",
    label: "Taking a screenshot",
    chip: true,
    ended: false,
    drag: true,
    tab: "t1",
    ...overrides,
  };
}

function render(
  activity: AgentActivityView | null,
  waitingForSignin = false,
  reducedMotion = false,
  extra: { preview?: AgentShotPreview; thumbnail?: AgentThumbnail; size?: AgentPageSize } = {},
) {
  return renderToStaticMarkup(
    <AgentActivity
      activity={activity}
      waitingForSignin={waitingForSignin}
      reducedMotion={reducedMotion}
      thumbnail={extra.thumbnail}
      preview={extra.preview}
      size={extra.size}
    />,
  );
}

const PREVIEW: AgentShotPreview = { key: "run:1", url: "blob:page" };
const THUMBNAIL: AgentThumbnail = { key: "run:1", tab: "t1", evidence: true };

function document(html: string) {
  return new Markup(html);
}

/** Rendered markup, read by `data-slot`: an element's opening tag and its class list. */
class Markup {
  constructor(readonly html: string) {}

  slot(name: string) {
    const match = new RegExp(`<[a-z]+ [^>]*data-slot="${name}"[^>]*>`).exec(this.html);

    return match?.[0] ?? null;
  }

  classes(name: string) {
    const tag = this.slot(name);
    const match = tag && /class="([^"]*)"/.exec(tag);

    return match ? match[1]!.split(" ") : [];
  }
}

describe("AgentActivity", () => {
  test("a viewport shot draws a closed marquee and names the step", () => {
    const page = document(render(view()));

    expect(page.classes("agent-activity-marquee")).toContain("border-2");
    expect(page.classes("agent-activity-marquee")).toContain("inset-1.5");
    expect(page.classes("agent-activity-marquee")).not.toContain("border-b-0");
    expect(page.slot("agent-activity-chip")).not.toBeNull();
    expect(page.html).toContain(">Taking a screenshot<");
  });

  test("a full-page shot's marquee is open at the bottom", () => {
    const page = document(render(view({ fullPage: true, label: "Taking a full-page screenshot" })));

    expect(page.classes("agent-activity-marquee")).toContain("border-b-0");
    expect(page.classes("agent-activity-marquee")).not.toContain("inset-1.5");
  });

  test("a dragged shot dims the page and drags a clear selection open with a crosshair", () => {
    const dragged = document(render(view({ drag: true })));
    const repeat = document(render(view({ drag: false })));

    expect(dragged.classes("agent-activity-scrim")).toContain("bg-black/45");
    expect(dragged.classes("agent-activity-scrim")).toContain("animate-activity-scrim");
    expect(dragged.classes("agent-activity-marquee")).toContain("animate-activity-marquee");
    expect(dragged.slot("agent-activity-cursor")).not.toBeNull();
    // A repeat shot shows the dim and the selection at once, with no crosshair.
    expect(repeat.slot("agent-activity-cursor")).toBeNull();
    expect(repeat.classes("agent-activity-scrim")).toContain("animate-activity-swap");
    expect(repeat.classes("agent-activity-marquee")).toContain("animate-activity-swap");
  });

  test("a full-page shot's dim keeps its hole open at the bottom", () => {
    const page = document(render(view({ fullPage: true })));

    expect(page.slot("agent-activity-scrim")).toContain("data-full-page");
    expect(page.classes("agent-activity-scrim")).toContain("animate-activity-scrim-full");
  });

  test("the crosshair counts the selection up to the page's size", () => {
    const sized = document(render(view(), false, false, { size: { width: 1280.4, height: 800 } }));
    const unsized = document(render(view()));

    const full = document(
      render(view({ fullPage: true }), false, false, { size: { width: 1280, height: 800 } }),
    );

    expect(sized.slot("agent-activity-size")).toContain("--activity-w:1280;--activity-h:800");
    expect(sized.slot("agent-activity-size")).toContain("data-count");
    expect(sized.classes("agent-activity-size")).toContain("animate-activity-count");
    expect(unsized.slot("agent-activity-size")).toBeNull();
    expect(full.slot("agent-activity-size")).not.toContain("data-count");
    expect(full.html).toContain(">Full page<");
  });

  test("a dragged shot's crosshair stays drawn after the end, so its own fade plays out", () => {
    const ended = document(render(view({ drag: true, ended: true, outcome: "done" })));

    expect(ended.classes("agent-activity-cursor")).toContain("animate-activity-marquee-cursor");
  });

  test("every shot's selection is a tinted box in the primary colour", () => {
    for (const evidence of [false, true]) {
      const page = document(render(view({ evidence, label: "Taking a screenshot" })));
      const classes = page.classes("agent-activity-marquee");

      expect(classes).toContain("border-primary");
      expect(classes).toContain("bg-primary/10");
    }
  });

  test("a done shot flashes and leaves; a failed one only fades", () => {
    const done = document(
      render(
        view({ ended: true, outcome: "done", evidence: true, label: "Saved as evidence" }),
        false,
        false,
        { preview: PREVIEW },
      ),
    );

    const failed = document(
      render(
        view({ ended: true, outcome: "failed", label: "Could not take the screenshot" }),
        false,
        false,
        { preview: PREVIEW },
      ),
    );

    expect(done.classes("agent-activity-shutter")).toContain("bg-white");
    expect(done.classes("agent-activity-marquee")).toContain("animate-activity-shot-out");
    expect(done.classes("agent-activity-scrim")).toContain("animate-activity-shot-out");
    expect(done.html).toContain(">Saved as evidence<");
    expect(done.html).toContain('data-icon="checkmark--filled"');
    expect(failed.slot("agent-activity-shutter")).toBeNull();
    expect(failed.classes("agent-activity-marquee")).toContain("animate-activity-out");
    expect(failed.html).toContain(">Could not take the screenshot<");
  });

  test("a thumbnail slides in with its image, apart from the cue, so the next step can't cut it", () => {
    const shown = document(
      render(view({ kind: "navigate", label: "Opening example.com" }), false, false, {
        thumbnail: THUMBNAIL,
        preview: PREVIEW,
      }),
    );

    const alone = document(render(null, false, false, { thumbnail: THUMBNAIL, preview: PREVIEW }));

    expect(shown.classes("agent-activity-thumbnail")).toContain("animate-activity-thumbnail");
    expect(shown.slot("agent-activity-thumbnail")).toContain('aria-hidden="true"');
    expect(shown.html).toContain('src="blob:page"');
    expect(shown.slot("agent-activity-load")).not.toBeNull();
    expect(alone.slot("agent-activity-thumbnail")).not.toBeNull();
  });

  test("a thumbnail needs its own image, and hides while the agent waits for sign-in", () => {
    const other = document(
      render(null, false, false, {
        thumbnail: THUMBNAIL,
        preview: { key: "run:2", url: "blob:other" },
      }),
    );

    const signin = document(render(null, true, false, { thumbnail: THUMBNAIL, preview: PREVIEW }));

    expect(other.slot("agent-activity-thumbnail")).toBeNull();
    expect(signin.slot("agent-activity-thumbnail")).toBeNull();
  });

  test("a navigation runs the load bar along the top", () => {
    const page = document(render(view({ kind: "navigate", label: "Opening example.com" })));

    expect(page.classes("agent-activity-load")).toContain("top-0");
    expect(page.slot("agent-activity-marquee")).toBeNull();
    expect(page.html).toContain('data-icon="launch"');
  });

  test("a scroll flashes the edge new content enters from, with no chip", () => {
    const down = document(
      render(view({ kind: "scroll", direction: "down", chip: false, label: "Scrolling down" })),
    );

    const up = document(
      render(view({ kind: "scroll", direction: "up", chip: false, label: "Scrolling up" })),
    );

    expect(down.classes("agent-activity-edge")).toContain("bottom-0");
    expect(up.classes("agent-activity-edge")).toContain("top-0");
    expect(down.slot("agent-activity-chip")).toBeNull();
    expect(down.html).not.toContain("Scrolling down");
  });

  test("a tab change dims the page under the veil, which lifts once it ends", () => {
    const start = document(render(view({ kind: "tab", op: "switch", label: "Switching to Docs" })));
    const end = document(render(view({ kind: "tab", ended: true, label: "Switching to Docs" })));

    expect(start.classes("agent-activity-veil")).toContain("opacity-50");
    expect(end.classes("agent-activity-veil")).toContain("opacity-0");
  });

  test("a wait's chip enters late, so a fast wait shows nothing", () => {
    const page = document(
      render(view({ kind: "wait", label: "Waiting for the page", delayChip: true })),
    );

    expect(page.classes("agent-activity-chip")).toContain("animate-activity-chip-in-late");
    expect(page.html).toContain('data-icon="time"');
  });

  test("the drawing never takes input and is hidden from assistive technology", () => {
    const page = document(render(view()));
    const layer = page.slot("agent-activity-layer");

    expect(page.classes("agent-activity")).toContain("pointer-events-none");
    expect(layer).toContain('aria-hidden="true"');
    // Nothing in it can take focus or a click, so input reaches the page beneath.
    expect(page.html).not.toMatch(/<(button|a|input)\b|tabindex|onclick/i);
  });

  test("a polite live region reads the chip's words, and nothing for a scroll", () => {
    const shot = document(render(view({ label: "Capturing evidence" })));
    const scroll = document(render(view({ kind: "scroll", chip: false, label: "Scrolling down" })));

    expect(shot.html).toMatch(
      /<span data-slot="agent-activity-status" aria-live="polite" class="sr-only">Capturing evidence<\/span>/,
    );
    expect(scroll.html).toContain(
      '<span data-slot="agent-activity-status" aria-live="polite" class="sr-only"></span>',
    );
  });

  test("while waiting for sign-in every cue hides and the chip asks for sign-in", () => {
    const page = document(render(view({ evidence: true }), true));

    expect(page.slot("agent-activity-marquee")).toBeNull();
    expect(page.slot("agent-activity-cursor")).toBeNull();
    expect(page.html).toContain(">Waiting for you to sign in<");
    expect(page.html).not.toContain("Taking a screenshot");
  });

  test("nothing draws without an activity, but the live region is ready", () => {
    const page = document(render(null));

    expect(page.slot("agent-activity-layer")).toBeNull();
    expect(page.slot("agent-activity-status")).not.toBeNull();
  });

  test("under reduced motion nothing moves, and the chip still shows", () => {
    const shot = document(render(view({ drag: true, evidence: true }), false, true));

    const done = document(
      render(view({ ended: true, outcome: "done" }), false, true, {
        preview: PREVIEW,
        thumbnail: THUMBNAIL,
      }),
    );

    const navigate = document(render(view({ kind: "navigate", label: "Going back" }), false, true));

    const movement =
      /animate-activity-(marquee|marquee-cursor|scrim|scrim-full|count|shot-out|shutter|thumbnail)(?![-\w])|starting:scale/;

    expect(shot.slot("agent-activity-cursor")).toBeNull();
    expect(shot.classes("agent-activity-marquee")).toContain("animate-activity-in");
    expect(shot.classes("agent-activity-scrim")).toContain("animate-activity-in");
    expect(done.slot("agent-activity-shutter")).toBeNull();
    expect(done.classes("agent-activity-thumbnail")).toContain("animate-activity-thumbnail-fade");
    expect(navigate.html).toContain("scale-x-60");

    for (const page of [shot, done, navigate]) {
      expect(page.html).not.toMatch(movement);
      expect(page.slot("agent-activity-chip")).not.toBeNull();
    }
  });
});

describe("AgentCursor", () => {
  test("fades out once the page has moved under it, and shows again without gone", () => {
    const gone = renderToStaticMarkup(
      <AgentCursor x={0.5} y={0.5} phase="move" sequence={1} gone />,
    );

    const back = renderToStaticMarkup(<AgentCursor x={0.5} y={0.5} phase="move" sequence={2} />);

    expect(gone).toContain("animate-cursor-gone");
    expect(gone).toContain('data-gone="true"');
    expect(back).not.toContain("animate-cursor-gone");
  });

  test("a pointer back from gone is drawn anew at its target instead of sliding there", () => {
    const shown = { gone: false, returns: 0 };
    const gone = cursorLife(shown, true);
    const back = cursorLife(gone, false);

    // Moving while shown keeps the same pointer, so it slides; coming back draws a new one.
    expect(cursorLife(shown, false)).toBe(shown);
    expect(cursorLife(gone, true)).toBe(gone);
    expect(gone.returns).toBe(0);
    expect(back).toEqual({ gone: false, returns: 1 });
    expect(cursorLife(cursorLife(back, true), false).returns).toBe(2);
  });

  test("a first pointer shows at once, with no fade in", () => {
    const first = renderToStaticMarkup(<AgentCursor x={0.2} y={0.4} phase="move" sequence={1} />);

    expect(first).not.toContain("animate-cursor-back");
  });
});
