import type { EveMessage } from "eve/client";
import { parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { Suspense, type ReactNode } from "react";
import { Button } from "@crm/ui/components/button";
import { preloadable } from "@crm/ui/lib/preloadable";
import { whenIdle } from "@crm/ui/lib/when-idle";
import { useMountEffect } from "@crm/ui/hooks/use-mount-effect";
import { publishedArtifact } from "./artifact.ts";

const Viewer = preloadable(() => import("./artifact-viewer.tsx"));
const params = { artifact: parseAsString, page: parseAsInteger.withDefault(1) };

export function ArtifactButton({ path, title }: { path: string; title: string }) {
  const [, set] = useQueryStates(params, { history: "push" });

  return (
    <Button
      variant="outline"
      onPointerEnter={() => void Viewer.preload()}
      onFocus={() => void Viewer.preload()}
      onClick={() => void set({ artifact: path, page: null })}
    >
      {title}
    </Button>
  );
}

export function ArtifactPane({
  messages,
  children,
  onAsk,
}: {
  messages: readonly EveMessage[];
  children: ReactNode;
  onAsk: (text: string) => Promise<void>;
}) {
  const [state, set] = useQueryStates(params, { history: "push" });
  useMountEffect(() => whenIdle(() => void Viewer.preload()));

  const active =
    state.artifact &&
    messages
      .flatMap((m) => m.parts)
      .map(publishedArtifact)
      .findLast((a) => a?.path === state.artifact);

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1">
      <div
        className={
          active
            ? "hidden min-h-0 min-w-0 flex-1 flex-col @3xl:flex"
            : "flex min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        {children}
      </div>
      {active && (
        <aside
          aria-label="Artifact viewer"
          className="flex min-h-0 min-w-0 flex-1 flex-col border-l"
        >
          <header className="flex items-center justify-between gap-3 border-b p-3">
            <h2 className="truncate text-sm font-medium">{active.title}</h2>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void set({ artifact: null, page: null })}
            >
              Close
            </Button>
          </header>
          <Suspense fallback={<output>Opening file…</output>}>
            <Viewer
              key={active.id}
              artifact={active}
              page={state.page}
              onPage={(page) => void set({ page }, { history: "replace" })}
              onClose={() => void set({ artifact: null, page: null })}
              onAsk={onAsk}
            />
          </Suspense>
        </aside>
      )}
    </div>
  );
}
