import { lazy, Suspense, type ReactNode } from "react";
import { AppMark } from "./brand.tsx";

// Decorative backdrop: its own chunk, never part of cold entry.
const CertificateWatermark = lazy(() => import("./certificate-watermark.tsx"));

/** Full-window layout for sign-in and workspace setup: certificate watermark, mark, title, content on frosted glass. */
export function OnboardingShell({ title, children }: { title: ReactNode; children: ReactNode }) {
  // Exactly the window's height, never scrolled: when the content is too tall, the panel gives up
  // the height and its own list scrolls instead (see WorkspaceForm).
  return (
    <main className="relative isolate flex h-svh flex-col items-center justify-center overflow-hidden px-6 py-8 select-none">
      <div className="app-region-drag fixed inset-x-0 top-0 h-10" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-background">
        <Suspense>
          {/* Fades in once the lazy chunk arrives, instead of popping in behind settled content. */}
          <CertificateWatermark className="size-full text-foreground animate-backdrop" />
        </Suspense>
      </div>
      <div className="flex max-h-full min-h-0 w-full max-w-xl flex-col items-center gap-8 text-center">
        <div className="animate-pop">
          <AppMark />
        </div>
        <h1 className="animate-enter enter-delay-1 text-5xl font-medium tracking-tight text-balance">
          {title}
        </h1>
        {/* Frosted glass behind the fields, so the lines and the pointer's light never cross them. */}
        <div className="animate-enter enter-delay-2 flex min-h-0 w-full flex-col items-center rounded-3xl bg-background/70 px-10 py-8 shadow-xl ring-1 ring-border backdrop-blur-3xl backdrop-saturate-150">
          {children}
        </div>
      </div>
    </main>
  );
}
