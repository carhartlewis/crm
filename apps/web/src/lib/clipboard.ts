import { toast } from "sonner";

/** What a copy says once it lands, or when the browser refuses it. */
export interface CopyToasts {
  readonly done: string;
  readonly failed: string;
}

const COPIED: CopyToasts = { done: "Copied", failed: "Couldn't copy that" };

/** The part of `navigator.clipboard` a copy needs; tests pass their own. */
export interface ClipboardWriter {
  writeText(text: string): Promise<void>;
}

/**
 * Copies text and toasts the outcome: the one clipboard path for messages, links and the
 * selection's links. Resolves whether the copy landed.
 */
export async function copyText(
  text: string,
  toasts: CopyToasts = COPIED,
  clipboard: ClipboardWriter = navigator.clipboard,
): Promise<boolean> {
  try {
    await clipboard.writeText(text);
    toast.success(toasts.done);

    return true;
  } catch {
    toast.error(toasts.failed);

    return false;
  }
}

const linkToasts = (count: number): CopyToasts =>
  count === 1
    ? { done: "Link copied", failed: "Couldn't copy the link" }
    : { done: "Links copied", failed: "Couldn't copy the links" };

/** Where a link copy writes, and what must hold for the links to open. */
export interface CopyLinksOptions {
  readonly clipboard?: ClipboardWriter;
  /**
   * Resolves whether the links will open for whoever gets them, as sharing their chats does
   * (ADR 0066). The copy starts at once, while the click still counts as the person's (a browser
   * may refuse a copy made after a wait), and reports once this resolves.
   */
  readonly opens?: Promise<boolean>;
}

/**
 * Copies links, one per line. Resolves whether the copy landed and the links open: when they
 * won't open, it says so instead of "Link copied".
 */
export async function copyLinks(
  urls: readonly string[],
  { clipboard = navigator.clipboard, opens = Promise.resolve(true) }: CopyLinksOptions = {},
): Promise<boolean> {
  const toasts = linkToasts(urls.length);

  const written = clipboard.writeText(urls.join("\n")).then(
    () => true,
    () => false,
  );

  const [copied, open] = await Promise.all([written, opens]);

  if (!copied) {
    toast.error(toasts.failed);

    return false;
  }

  if (!open) {
    toast.error(
      urls.length === 1
        ? "The chat couldn't be shared, so its link won't open for others"
        : "The chats couldn't be shared, so their links won't open for others",
    );

    return false;
  }

  toast.success(toasts.done);

  return true;
}
