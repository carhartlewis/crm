import { storeSourceId } from "@comp/core/memory";
import add from "@carbon/icons/es/add/16.js";
import { MEMORY_CORE_ID } from "@comp/core/api";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { preloadable } from "@comp/ui/lib/preloadable";
import {
  MemoryGraphSkeleton,
  MemoryGraphToolbar,
  type MemoryGraphDocuments,
  type MemoryGraphLabels,
} from "@comp/ui/patterns/memory-graph";
import {
  keepPreviousData,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { parseAsBoolean, parseAsString, useQueryStates } from "nuqs";
import { Suspense } from "react";
import { type MemoryTarget, memorySearchQuery } from "../../lib/memory.ts";
import { syncedMemoryGraph } from "../../lib/memory-graph.ts";
import { useMemoryRows } from "../../lib/memory-sync.ts";
import { memoryOn, sessionQuery } from "../../lib/session.ts";
import { AddNoteSheet } from "./add-note-sheet.tsx";
import {
  graphLayoutDocuments,
  keepRecordLayout,
  memoryLayoutQuery,
  prefetchMemoryLayout,
  rememberLayout,
} from "./memory-layout.ts";
import { sourceKindLabel } from "./memory-copy.ts";

const MemoryCanvas = preloadable(() => import("./memory-canvas.tsx"));

const SourceSheet = preloadable(() => import("./source-sheet.tsx"));

const AddIcon = carbonIcon(add);

/**
 * Warm a record's Knowledge tab before it opens: the graph's chunk, then its layout in a worker,
 * from the synced rows (ADR 0037), so the tab paints at once like the others with no layout work.
 * Nothing asks the API; a layout already made is not made again.
 */
export function warmMemory(
  queryClient: QueryClient,
  userId: string,
  workspaceId: string,
  target: MemoryTarget,
) {
  void MemoryCanvas.preload();
  // A failed first sync only skips the warm-up: the tab shows its skeleton until rows arrive.
  void prefetchMemoryLayout(queryClient, userId, workspaceId, target).catch(() => undefined);
}

const NO_DOCUMENTS: MemoryGraphDocuments = [];

/** Overlay state in the URL, so a source or a search is linkable and back-button safe. */
const params = {
  mq: parseAsString.withDefault(""),
  source: parseAsString,
  note: parseAsBoolean.withDefault(false),
};

const LABELS: MemoryGraphLabels = {
  documentGroup: "Sources",
  documentTypeFallback: "Source",
  documentSourceEdge: "Source link",
  documentToMemoryEdge: "Source to fact",
  memoryCount: (count) => `${count} ${count === 1 ? "fact" : "facts"}`,
  documentIdLabel: "Source",
  viewDocument: "Open source",
  goToDocument: "Go to source",
  nextDocument: "Next source",
  previousDocument: "Previous source",
  showMemory: "Go to fact",
  loadingMoreDocuments: (count) => `Loading ${count} sources`,
};

export interface MemoryViewProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly target: MemoryTarget;
  /** Who the memory is about: the workspace's or the record's name, in copy and as the core. */
  readonly subject: string;
  /** Fill the parent's height (Workspace Memory, a company's tab) rather than a fixed height. */
  readonly fill?: boolean;
  /** The record's agent is still researching: facts are on their way. */
  readonly researching?: boolean;
}

/**
 * Add a note. Website research needs no button: it runs when the workspace or company is
 * created, and when its website changes.
 */
export function MemoryActions() {
  const [, setState] = useQueryStates(params, { history: "push" });

  return (
    <Button
      size="sm"
      onPointerEnter={() => void MemoryCanvas.preload()}
      onClick={() => void setState({ note: true })}
    >
      <AddIcon data-icon="inline-start" />
      Add note
    </Button>
  );
}

/**
 * A memory as comp-neo shows it: Supermemory's graph of sources and the facts read from them,
 * with search over the facts. Opening a source lists its facts, where members forget wrong ones.
 * Drawn from the synced copy (ADR 0037): it opens with no request, and new facts, forgets and
 * finished sources arrive through sync.
 */
export function MemoryView(props: MemoryViewProps) {
  // Whether memory is on rides on the session, which every page loads first: no request here.
  const { data: enabled = true } = useQuery({ ...sessionQuery, select: memoryOn });

  // With memory off, the memory shapes never open.
  if (!enabled) {
    return (
      <p className="text-pretty text-sm text-muted-foreground">
        Memory is off. Set SUPERMEMORY_API_KEY on the API to let Comp AI remember what it learns.
      </p>
    );
  }

  return <SyncedMemoryView {...props} />;
}

function SyncedMemoryView({
  userId,
  workspaceId,
  target,
  subject,
  fill = false,
  researching = false,
}: MemoryViewProps) {
  const [state, setState] = useQueryStates(params, { history: "push" });

  const queryClient = useQueryClient();

  const rows = useMemoryRows(workspaceId, target);

  // Until the first sync, an empty memory is unknown: the frame shows its skeleton.
  const graph = rows.ready ? syncedMemoryGraph(workspaceId, target, rows, subject) : undefined;

  const processing = rows.sources.some((source) => source.status === "processing");

  // Where the nodes start: kept or worker-made positions, so the canvas does no layout work.
  // Until they're known the frame shows its skeleton, not a busy main thread.
  const layoutQuery = memoryLayoutQuery(userId, workspaceId, target, graphLayoutDocuments(graph));

  const layout = useQuery({
    ...layoutQuery,
    enabled: graph !== undefined,
    placeholderData: (previous, previousQuery) =>
      keepRecordLayout(previous, previousQuery, layoutQuery.queryKey),
  });

  const query = state.mq.trim().slice(0, 500);

  const search = useQuery({
    ...memorySearchQuery(userId, workspaceId, target, query),
    enabled: query !== "",
    placeholderData: keepPreviousData,
  });

  const documents = (graph?.documents ?? []).map((document) => ({
    id: document.id,
    title: document.title,
    summary: document.summary,
    documentType: sourceKindLabel(document.documentType),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    memories: [...document.memories],
  }));

  const ready = graph !== undefined && layout.data !== undefined;
  const hits = query ? (search.data ?? []) : [];
  const highlighted = [...new Set(hits.flatMap((hit) => (hit.sourceId ? [hit.sourceId] : [])))];
  const open = graph?.documents.find((document) => document.id === state.source);

  return (
    <>
      <Suspense fallback={<MemoryGraphSkeleton fill={fill} />}>
        <MemoryCanvas
          fill={fill}
          documents={ready ? documents : NO_DOCUMENTS}
          initialPositions={layout.data}
          onLayoutSettled={(positions) =>
            rememberLayout(queryClient, userId, workspaceId, target, positions)
          }
          label={`What Comp AI knows about ${subject}`}
          labels={LABELS}
          loading={!ready}
          highlightIds={highlighted}
          onOpenMemory={(id) => {
            // A drawn core (before research lands) is not stored: there is no source to open.
            if (id === MEMORY_CORE_ID) return;

            void SourceSheet.preload();
            void setState({ source: id });
          }}
          empty={
            query
              ? "No matching facts."
              : processing || researching
                ? `Learning about ${subject}…`
                : `Nothing remembered about ${subject} yet. Add a note, or tell the assistant.`
          }
          toolbar={
            <MemoryGraphToolbar
              query={query}
              labels={{ search: "Search memory", clear: "Clear search", results: "Matching facts" }}
              onSearch={(mq) => void setState({ mq })}
              results={hits.map((hit) => ({ id: hit.id, kind: "fact" as const, text: hit.text }))}
              onOpenResult={(result) => {
                const sourceId = hits.find((hit) => hit.id === result.id)?.sourceId;

                if (sourceId) void setState({ source: sourceId });
              }}
              status={
                search.isFetching
                  ? "Searching memory…"
                  : search.error
                    ? search.error.message
                    : search.isSuccess && hits.length === 0
                      ? "No matching facts."
                      : undefined
              }
            />
          }
          summary={
            graph ? (
              <>
                <span>{`Facts: ${graph.totals.facts} · Sources: ${graph.totals.sources}`}</span>
                {processing ? (
                  <output>Learning from new sources…</output>
                ) : researching ? (
                  <output>Researching — facts appear as they are found.</output>
                ) : null}
              </>
            ) : undefined
          }
        />
      </Suspense>
      {state.note ? (
        <AddNoteSheet
          workspaceId={workspaceId}
          target={target}
          subject={subject}
          onClose={() => void setState({ note: false })}
        />
      ) : null}
      {state.source ? (
        <Suspense fallback={null}>
          <SourceSheet
            userId={userId}
            workspaceId={workspaceId}
            target={target}
            source={open ?? null}
            row={rows.sources.find((source) => storeSourceId(source.id) === open?.id)}
            onClose={() => void setState({ source: null })}
          />
        </Suspense>
      ) : null}
    </>
  );
}
