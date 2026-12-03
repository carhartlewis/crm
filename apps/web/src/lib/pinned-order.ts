import { parsePinKey, type PinKey, pinKey } from "@comp/core/chat";
import { useSyncExternalStore } from "react";

/**
 * The order of Pinned chats, per user (ADR 0018, spec 4.2). Tabs are fixed and not in this
 * order. The synced `sidebar` row is the source; this localStorage copy lets the shell and
 * ⌥7–⌥9 read the order synchronously, before the chats chunk loads. Read through
 * `useSyncExternalStore`, so other tabs follow along.
 */
const DEFAULT_ORDER: readonly PinKey[] = [];
const storageKey = (userId: string) => `comp:pinned:${userId}`;
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; order: readonly PinKey[] }>();

/** The stored JSON as a list of strings; anything else (missing, corrupt, edited) is empty. */
export function parseStoredOrder(raw: string | null): readonly string[] {
  try {
    const value: unknown = raw === null ? [] : JSON.parse(raw);

    return Array.isArray(value)
      ? value.filter((item): item is string => String(item) === item)
      : [];
  } catch {
    return [];
  }
}

/** A stored entry as a pin key: chats only. Pages, now fixed tabs, and older kinds are dropped. */
function toPinKey(entry: string): PinKey | undefined {
  const pin = parsePinKey(entry);

  return pin?.kind === "chat" ? pinKey(pin.kind, pin.id) : undefined;
}

/** The pinned chats in the saved order, without duplicates or keys of other kinds. */
export function normalizeOrder(saved: readonly string[]): readonly PinKey[] {
  const keys = new Set<PinKey>();

  for (const entry of saved) {
    const key = toPinKey(entry);

    if (key) keys.add(key);
  }

  return [...keys];
}

/** Moves the item at `from` to `to`, shifting the items between. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);

  if (item !== undefined) next.splice(to, 0, item);

  return next;
}

function readRaw(userId: string) {
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

export function readPinnedOrder(userId: string): readonly PinKey[] {
  const raw = readRaw(userId);
  const cached = cache.get(userId);

  // Same snapshot for the same stored value: useSyncExternalStore compares by identity.
  if (cached?.raw === raw) return cached.order;

  const order = normalizeOrder(parseStoredOrder(raw));

  cache.set(userId, { raw, order });

  return order;
}

/** Whether the device has an order saved from before the synced row existed. */
export function hasStoredOrder(userId: string) {
  return readRaw(userId) !== null;
}

export function writePinnedOrder(userId: string, order: readonly PinKey[]) {
  const raw = JSON.stringify(order);

  // Writing the same order again (each sync of the row) must not wake every subscriber.
  if (readRaw(userId) === raw) return;

  try {
    localStorage.setItem(storageKey(userId), raw);
  } catch {
    // Storage is full or blocked: the order lasts until reload.
    cache.set(userId, { raw: readRaw(userId), order });
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function usePinnedOrder(userId: string) {
  return useSyncExternalStore(
    subscribe,
    () => readPinnedOrder(userId),
    () => DEFAULT_ORDER,
  );
}
