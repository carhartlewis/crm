/** The image cache's logo copy as one named effect (ADR 0062). */
import type { ImageCache } from "@comp/core/storage";
import { Effect } from "effect";
import { LogoUnavailable } from "./errors.ts";

/** Copies the website's logo into storage: its URL, or `null` when the site has none. */
export const fetchLogo = (images: ImageCache, website: string) =>
  Effect.tryPromise({
    try: () => images.logo(website),
    catch: (cause) => new LogoUnavailable({ cause }),
  });
