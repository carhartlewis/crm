import add from "@carbon/icons/es/add/16.js";
import { MEMORY_CORE_ID } from "@crm/core/api";
import { Button } from "@crm/ui/components/button";
import { carbonIcon } from "@crm/ui/components/icon";
import { preloadable } from "@crm/ui/lib/preloadable";
import {
  MemoryGraphSkeleton,
  MemoryGraphToolbar,
  type MemoryGraphDocuments,
  type MemoryGraphLabels,
} from "@crm/ui/patterns/memory-graph";
import {
  keepPreviousData,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { parseAsBoolean, parseAsString, useQueryStates } from "nuqs";
import { Suspense } from "react";
import {
  knowledgeQuery,
  type MemoryTarget,
  memoryGraphQuery,
  memorySearchQuery,
  warmMemoryQueries,
} from "../../lib/memory.ts";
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
 * Warm a record's Knowledge tab before it opens: the graph's chunk, its sources and its facts,
 * then the graph's layout in a worker, so the tab paints at once like the others with no layout
 * work. A repeat within a minute fetches nothing.
 */
export function warmMemory(
  queryClient: QueryClient,
  userId: string,
  workspaceId: string,
  target: MemoryTarget,
) {
  void MemoryCanvas.preload();
  void warmMemoryQueries(queryClient, userId, workspaceId, target).then(() =>
    prefetchMemoryLayout(queryClient, userId, workspaceId, target),
  );
}

const POLL_MS = 4_000;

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
  /** Who the memory is about, in copy: the workspace's or the company's name. */
  readonly subject: string;
  /** Fill the parent's height (Workspace Memory, a company's tab) rather than a fixed height. */
  readonly fill?: boolean;
  /** Until when (epoch ms) an empty memory waits for its first source: a new company's research. */
  readonly expectUntil?: number;
  /** Keep looking for sources while the record's agent is still researching. */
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
 */
export function MemoryView({
  userId,
  workspaceId,
  target,
  subject,
  fill = false,
  expectUntil = 0,
  researching = false,
}: MemoryViewProps) {
  const [state, setState] = useQueryStates(params, { history: "push" });

  const queryClient = useQueryClient();

  const knowledge = useQuery(knowledgeQuery(userId, workspaceId, target, expectUntil, researching));

  const sources = knowledge.data?.sources ?? [];

  const processing = sources.some((source) => source.status === "processing");

  // When the last source finished; a graph read before then misses its facts, so read it again.
  const settledAt = Math.max(0, ...sources.map((source) => Date.parse(source.updatedAt) || 0));

  const graph = useQuery({
    ...memoryGraphQuery(userId, workspaceId, target),
    refetchInterval: (query) =>
      processing || query.state.dataUpdatedAt < settledAt ? POLL_MS : false,
  });

  // Where the nodes start: kept or worker-made positions, so the canvas does no layout work.
  // Until they're known the frame shows its skeleton, not a busy main thread.
  const layoutQuery = memoryLayoutQuery(
    userId,
    workspaceId,
    target,
    graphLayoutDocuments(graph.data),
  );

  const layout = useQuery({
    ...layoutQuery,
    enabled: graph.data !== undefined,
    placeholderData: (previous, previousQuery) =>
      keepRecordLayout(previous, previousQuery, layoutQuery.queryKey),
  });

  const query = state.mq.trim().slice(0, 500);

  const search = useQuery({
    ...memorySearchQuery(userId, workspaceId, target, query),
    enabled: query !== "",
    placeholderData: keepPreviousData,
  });

  if (knowledge.data && !knowledge.data.enabled) {
    return (
      <p className="text-pretty text-sm text-muted-foreground">
        Memory is off. Set SUPERMEMORY_API_KEY on the API to let the CRM remember what it learns.
      </p>
    );
  }

  const documents = (graph.data?.documents ?? []).map((document) => ({
    id: document.id,
    title: document.title,
    summary: document.summary,
    documentType: sourceKindLabel(document.documentType),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    memories: [...document.memories],
  }));

  const hits = query ? (search.data ?? []) : [];
  const highlighted = [...new Set(hits.flatMap((hit) => (hit.sourceId ? [hit.sourceId] : [])))];
  const open = graph.data?.documents.find((document) => document.id === state.source);

  return (
    <>
      <Suspense fallback={<MemoryGraphSkeleton fill={fill} />}>
        <MemoryCanvas
          fill={fill}
          documents={layout.data ? documents : NO_DOCUMENTS}
          initialPositions={layout.data}
          onLayoutSettled={(positions) =>
            rememberLayout(queryClient, userId, workspaceId, target, positions)
          }
          label={`What the CRM knows about ${subject}`}
          labels={LABELS}
          loading={graph.isPending || !layout.data}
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
            graph.data ? (
              <>
                <span>{`Facts: ${graph.data.totals.facts} · Sources: ${graph.data.totals.sources}`}</span>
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
            onClose={() => void setState({ source: null })}
          />
        </Suspense>
      ) : null}
    </>
  );
}
