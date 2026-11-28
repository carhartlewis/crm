import type { EveMessage } from "eve/client";
import { parseAsBoolean, parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { Suspense, type ReactNode } from "react";
import { Button } from "@crm/ui/components/button";
import { preloadable } from "@crm/ui/lib/preloadable";
import { whenIdle } from "@crm/ui/lib/when-idle";
import { useMountEffect } from "@crm/ui/hooks/use-mount-effect";
import { publishedArtifact } from "./artifact.ts";

const Viewer = preloadable(() => import("./artifact-viewer.tsx"));

const params = {
  artifact: parseAsString,
  artifactPage: parseAsInteger.withDefault(1),
  expanded: parseAsBoolean.withDefault(false),
};

export function ArtifactButton({ path, title }: { path: string; title: string }) {
  const [, set] = useQueryStates(params, { history: "push" });

  return (
    <Button
      variant="outline"
      onPointerEnter={() => void Viewer.preload()}
      onFocus={() => void Viewer.preload()}
      onClick={() => void set({ artifact: path, artifactPage: null })}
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

  const files = new Map<string, NonNullable<ReturnType<typeof publishedArtifact>>>();

  if (state.artifact) {
    for (const message of messages) {
      for (const part of message.parts) {
        const file = publishedArtifact(part);

        if (file) files.set(file.path, file);
      }
    }
  }

  const active = files.get(state.artifact ?? "");

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1">
      <div
        className={
          active && state.expanded
            ? "hidden"
            : active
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
            {files.size > 1 ? (
              <select
                aria-label="Artifact"
                className="min-w-0 flex-1 truncate bg-transparent text-sm"
                value={active.path}
                onChange={(event) => void set({ artifact: event.target.value, artifactPage: null })}
              >
                {Array.from(files.values(), (file) => (
                  <option key={file.path} value={file.path}>
                    {file.title}
                  </option>
                ))}
              </select>
            ) : (
              <h2 className="mr-auto truncate text-sm font-medium">{active.title}</h2>
            )}
            <div className="hidden @3xl:block">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void set({ expanded: !state.expanded })}
              >
                {state.expanded ? "Show chat" : "Expand"}
              </Button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void set({ artifact: null, artifactPage: null, expanded: null })}
            >
              Close
            </Button>
          </header>
          <Suspense fallback={<output>Opening file…</output>}>
            <Viewer
              key={active.id}
              artifact={active}
              page={state.artifactPage}
              onPage={(page) => void set({ artifactPage: page }, { history: "replace" })}
              onClose={() => void set({ artifact: null, artifactPage: null, expanded: null })}
              onAsk={onAsk}
            />
          </Suspense>
        </aside>
      )}
    </div>
  );
}
