import type { TaskItem } from "@comp/compliance/tasks";
import type { Task } from "./compliance/rows.ts";
import { isKindTask, taskItems } from "./compliance/tasks.ts";

/**
 * Sign-in tasks (ADR 0061): "Sign in again for scheduled captures" lists the browser sign-ins
 * that scheduled captures wait for. Its fix is a chat whose browser opens the sign-in page, as a
 * native notice opens, so opening one goes straight there instead of to a sheet.
 */

/** The `ref` prefix of a sign-in item (`signinLostRef` in `@comp/compliance`). */
const SIGNIN_REF_PREFIX = "browser_signin:";

/** The sign-in a task item is about, or null. */
export function signinIdOfRef(ref: string | null | undefined): string | null {
  if (!ref?.startsWith(SIGNIN_REF_PREFIX)) return null;

  const id = ref.slice(SIGNIN_REF_PREFIX.length);

  return id === "" ? null : id;
}

/**
 * The one sign-in a kind task asks for, when that is all it holds; null otherwise, so a task
 * with several sign-ins still opens its sheet and each one opens from its row there.
 */
export function onlySigninOf(task: Pick<Task, "producer" | "subject_ref" | "items">) {
  if (!isKindTask(task)) return null;

  const items: readonly TaskItem[] = taskItems(task);
  const [only] = items;

  return items.length === 1 ? signinIdOfRef(only?.ref) : null;
}
