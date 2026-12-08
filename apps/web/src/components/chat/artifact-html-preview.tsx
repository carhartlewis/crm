import { useRef } from "react";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";

/** The frame owns scrolling, including input momentum and nested overflow regions. */
export function HtmlPreview({
  html,
  title,
  onQuote,
  onComment,
  onClose,
}: {
  html: string;
  title: string;
  onQuote: (value: string) => void;
  /** Alt+M asks the agent about the selection; absent for a reader (ADR 0066). */
  onComment?: ((value: string) => void) | undefined;
  onClose: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const refs = useRef<(() => void) | null>(null);
  useMountEffect(() => () => refs.current?.());

  function bind() {
    refs.current?.();
    const doc = frame.current?.contentDocument;

    const scroll = doc?.scrollingElement;
    const bar = rail.current;
    const handle = thumb.current;

    if (!doc || !scroll || !bar || !handle) return;

    let travel = 0;
    let limit = 0;
    let grab = 0;

    const paint = () => {
      const height = bar.clientHeight;

      const length = Math.min(
        height,
        Math.max(24, (height * scroll.clientHeight) / Math.max(1, scroll.scrollHeight)),
      );

      travel = height - length;
      limit = scroll.scrollHeight - scroll.clientHeight;
      bar.style.visibility = limit > 1 ? "visible" : "hidden";
      handle.style.height = length + "px";
      handle.style.transform = `translateY(${limit > 0 ? (travel * scroll.scrollTop) / limit : 0}px)`;
    };

    const move = (event: PointerEvent) => {
      if (!bar.hasPointerCapture(event.pointerId) || travel <= 0) return;
      scroll.scrollTop =
        ((event.clientY - bar.getBoundingClientRect().top - grab) * limit) / travel;
    };

    const press = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      grab =
        event.target === handle
          ? event.clientY - handle.getBoundingClientRect().top
          : handle.clientHeight / 2;
      bar.setPointerCapture(event.pointerId);
      move(event);
    };

    // The thumb lives outside the frame. Forward input landing on this ten-pixel strip.
    const wheelOnRail = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1;
      event.preventDefault();
      scroll.scrollBy(event.deltaX * unit, event.deltaY * unit);
    };

    const resize = new ResizeObserver(paint);
    resize.observe(bar);
    resize.observe(doc.body);
    doc.addEventListener("scroll", paint, { passive: true });
    bar.addEventListener("wheel", wheelOnRail, { passive: false });
    bar.addEventListener("pointerdown", press);
    bar.addEventListener("pointermove", move);
    paint();

    function selection() {
      const text = doc?.getSelection()?.toString();

      if (text) onQuote(text.slice(0, 4000));
    }

    function key(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();

      if (onComment && event.altKey && event.code === "KeyM") {
        event.preventDefault();
        onComment(doc?.getSelection()?.toString().slice(0, 4000) ?? "");
      }
    }

    const openLink = (event: MouseEvent) => {
      const view = doc.defaultView;

      if (!view || !(event.target instanceof view.Element)) return;
      const href = event.target.closest("a")?.getAttribute("href");

      if (!href) return;
      event.preventDefault();

      if (href.startsWith("#")) {
        const id = URL.parse(href, "https://preview.invalid")?.hash.slice(1);

        if (id) doc.getElementById(id)?.scrollIntoView();
        else scroll.scrollTop = 0;
      } else if (/^(https:\/\/|mailto:)/i.test(href))
        window.open(href, "_blank", "noopener,noreferrer");
    };

    doc.addEventListener("click", openLink);
    doc.addEventListener("selectionchange", selection);
    doc.addEventListener("keydown", key);
    refs.current = () => {
      doc.removeEventListener("click", openLink);
      resize.disconnect();
      doc.removeEventListener("scroll", paint);
      bar.removeEventListener("wheel", wheelOnRail);
      bar.removeEventListener("pointerdown", press);
      bar.removeEventListener("pointermove", move);
      doc.removeEventListener("selectionchange", selection);
      doc.removeEventListener("keydown", key);
    };
  }

  return (
    <div className="relative size-full">
      <iframe
        ref={frame}
        title={title}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className="block size-full border-0 in-data-resizing-artifact:pointer-events-none"
        srcDoc={html}
        onLoad={bind}
      />
      <div
        ref={rail}
        aria-hidden="true"
        className="invisible absolute inset-y-0 right-0 w-2.5 touch-none"
      >
        <div
          ref={thumb}
          className="absolute inset-x-0.5 rounded-full bg-muted-foreground/45 hover:bg-muted-foreground/65"
        />
      </div>
    </div>
  );
}
