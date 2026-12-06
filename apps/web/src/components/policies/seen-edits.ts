type Store = Pick<Storage, "getItem" | "setItem">;

const key = (userId: string, versionId: string) => `comp:policy-edit-seen:${userId}:${versionId}`;

function browserStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * The agent's edit marks show one time per version and person. Without
 * storage nothing is remembered, so the marks stay off: a repeat is worse than a miss.
 */
export function editUnseen(userId: string, versionId: string, store = browserStore()) {
  try {
    return store?.getItem(key(userId, versionId)) === null;
  } catch {
    return false;
  }
}

export function markEditSeen(userId: string, versionId: string, store = browserStore()) {
  try {
    store?.setItem(key(userId, versionId), "1");
  } catch {
    // Storage is full or blocked: the marks may show again, which is harmless.
  }
}
