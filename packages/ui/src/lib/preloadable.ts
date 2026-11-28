import { createElement, use, type ComponentType } from "react";

/**
 * A code-split component that can be warmed before it renders. `React.lazy` suspends for a
 * scheduler tick (often ~300 ms of fallback) even when the chunk is already downloaded; this
 * renders synchronously once `preload()` has resolved, and suspends only if it hasn't.
 *
 *   const Settings = preloadable(() => import("./settings.tsx"));
 *   <button onPointerEnter={Settings.preload}>Settings</button>
 */
export function preloadable<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  type Component = ComponentType<P>;

  type Chunk = Promise<Component> & {
    status: "pending" | "fulfilled" | "rejected";
    value?: Component;
    reason?: unknown;
  };

  let chunk: Chunk | undefined;

  function loadChunk(): Chunk {
    const promise = load().then((module) => module.default);
    const result: Chunk = Object.assign(promise, { status: "pending" as const });

    // React reads these fields synchronously, including when a hover finished loading the
    // component before its first render. A cold render reads the same promise on its retry.
    void promise.then(
      (component) => {
        result.value = component;
        result.status = "fulfilled";

        return component;
      },
      (error) => {
        result.reason = error;
        result.status = "rejected";
      },
    );

    return result;
  }

  function preload() {
    if (!chunk || chunk.status === "rejected") chunk = loadChunk();

    return chunk;
  }

  function Preloadable(props: P) {
    chunk ??= loadChunk();

    const promise: Promise<Component> = chunk;

    return createElement(use(promise), props);
  }

  return Object.assign(Preloadable, { preload });
}
