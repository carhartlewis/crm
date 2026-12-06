/** What the `Memory` layer gives each part of the service. */
import type { MemorySubject } from "@comp/memory";
import type { Effect } from "effect";
import type { BackendStore, MemoryBackendService } from "./memory-backend.ts";
import type { MemoryCopiesService } from "./memory-copies.ts";
import type { MemoryDirectoryService } from "./memory-directory.ts";
import type { MemoryKv } from "./memory-kv-adapter.ts";
import type { MemoryMirrorService } from "./memory-mirror.ts";

export interface MemoryCore {
  readonly prefix: string;
  /** Null: memory is off. */
  readonly store: BackendStore | null;
  readonly research: MemoryBackendService["research"];
  readonly directory: MemoryDirectoryService;
  readonly mirror: MemoryMirrorService;
  readonly copies: MemoryCopiesService;
  readonly kv: MemoryKv;
  /**
   * Runs work off the request path in the layer's scope, such as a note's store write; its
   * failure is logged as a warning under `label`. Closing the layer interrupts it.
   */
  readonly background: (
    label: string,
    work: Effect.Effect<unknown, unknown>,
  ) => Effect.Effect<void>;
  readonly namespace: (workspaceId: string, subject: MemorySubject) => string;
}
