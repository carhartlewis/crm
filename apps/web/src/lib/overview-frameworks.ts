import { useSyncExternalStore } from "react";

/**
 * Whether Overview shows every framework or the first three (spec 4.3), per viewer on this
 * device: a view preference like the sidebar's sections, not synced. Read with
 * `useSyncExternalStore`, so other windows follow along.
 */
const storageKey = (userId: string) => `comp:overview-frameworks:${userId}`;
const listeners = new Set<() => void>();
const fallback = new Map<string, boolean>();

function read(userId: string) {
  try {
    return localStorage.getItem(storageKey(userId)) === "open";
  } catch {
    return fallback.get(userId) ?? false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith("comp:overview-frameworks:")) listener();
  };

  window.addEventListener("storage", onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setOverviewFrameworksOpen(userId: string, open: boolean) {
  fallback.set(userId, open);

  try {
    if (open) localStorage.setItem(storageKey(userId), "open");
    else localStorage.removeItem(storageKey(userId));
  } catch {
    // Storage is blocked: the choice lasts until reload.
  }

  for (const listener of listeners) listener();
}

export function useOverviewFrameworksOpen(userId: string) {
  return useSyncExternalStore(
    subscribe,
    () => read(userId),
    () => false,
  );
}
