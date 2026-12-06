import { Layer } from "effect";
import { AuthStore } from "../domains/auth/auth-store.ts";
import { Auth } from "../domains/auth/auth.ts";
import { ComplianceKit } from "../domains/compliance/compliance-kit.ts";
import { HubQueue } from "../domains/hub/hub-queue.ts";
import { HubRegistry } from "../domains/hub/hub-registry.ts";
import { HubStore } from "../domains/hub/hub-store.ts";
import { Hub } from "../domains/hub/hub.ts";
import { MemoryBackend } from "../domains/memory/memory-backend.ts";
import { MemoryCopies } from "../domains/memory/memory-copies.ts";
import { MemoryDirectory } from "../domains/memory/memory-directory.ts";
import { MemoryMirror } from "../domains/memory/memory-mirror.ts";
import { Memory } from "../domains/memory/memory.ts";
import { WorkflowQueue } from "../domains/workflows/engine/workflow-queue.ts";
import { WorkflowStore } from "../domains/workflows/workflow-store.ts";

/**
 * The hub (ADR 0054) over its store, queue and listeners. The workflows queue stays exposed: the
 * hub queue enqueues engine runs on it, and so do browser captures and the engine.
 */
export const HubLayer = Hub.layer.pipe(
  Layer.provide([HubStore.layer, HubQueue.layer, HubRegistry.layer]),
  Layer.provideMerge(WorkflowQueue.layer),
);

/** Workspace and company memory (ADR 0014); the copy worker and backfill run in its scope. */
export const MemoryLayer = Memory.layer.pipe(
  Layer.provide([MemoryCopies.layer, MemoryDirectory.layer, MemoryMirror.layer]),
  Layer.provide(MemoryBackend.layer),
);

/** better-auth and the session lookups; its hooks record to the hub and research memory. */
export const AuthLayer = Auth.layer.pipe(Layer.provide(AuthStore.layer));

/**
 * Services that many domains share: the hub, the compliance kit every compliance store uses,
 * memory, auth and the workflow store. Needs the platform layer.
 */
export const SharedLayer = AuthLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(ComplianceKit.layer, MemoryLayer, WorkflowStore.layer)),
  Layer.provideMerge(HubLayer),
);
