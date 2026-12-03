import { useSidebar } from "@comp/ui/components/sidebar";
import { useRouter } from "@tanstack/react-router";
import { useHotkeys } from "react-hotkeys-hook";
import { parsePinKey } from "@comp/core/chat";
import { type CreateKind, useCreateSheet } from "../../lib/create-sheet.ts";
import { pages } from "../../lib/pages.ts";
import { usePinnedOrder } from "../../lib/pinned-order.ts";
import { pinnedChatShortcut, type Shortcut, shortcuts, toHotkey } from "../../lib/shortcuts.ts";

// ⌘ shortcuts work everywhere, text fields included. The ⌥ ones (the library's default) stay
// out of text fields, where Option types characters.
const EVERYWHERE = { enableOnFormTags: true, enableOnContentEditable: true, preventDefault: true };
const OUTSIDE_TEXT = { preventDefault: true };

/** Each create sheet's hotkey (spec 4.4 to 4.8). */
const createEntries: readonly (readonly [CreateKind, Shortcut])[] = [
  ["task", shortcuts.newTask],
  ["person", shortcuts.newPerson],
  ["policy", shortcuts.newPolicy],
  ["vendor", shortcuts.newVendor],
  ["risk", shortcuts.newRisk],
];

/** The shell's global keys. Never animated. */
export function Shortcuts({
  userId,
  togglePalette,
}: {
  userId: string;
  togglePalette: () => void;
}) {
  const router = useRouter();
  const { toggleSidebar } = useSidebar();
  // ⌥7–⌥9 open the first three pinned chats, in the order the sidebar shows them.
  const chats = usePinnedOrder(userId).slice(0, 3);
  const [, setCreate] = useCreateSheet();

  useHotkeys(toHotkey(shortcuts.palette), togglePalette, EVERYWHERE, [togglePalette]);
  useHotkeys(toHotkey(shortcuts.sidebar), toggleSidebar, EVERYWHERE, [toggleSidebar]);
  useHotkeys(toHotkey(shortcuts.back), () => router.history.back(), EVERYWHERE, [router]);
  useHotkeys(toHotkey(shortcuts.forward), () => router.history.forward(), EVERYWHERE, [router]);

  // Create sheets open from any page, but not while typing: in a field, ⌥⇧ letters still type
  // their characters. Held keys repeat, so one press opens one sheet.
  useHotkeys(
    createEntries.map(([, shortcut]) => toHotkey(shortcut)),
    (event) => {
      const kind = createEntries.find(([, shortcut]) => shortcut.code === event.code)?.[0];

      if (kind && !event.repeat) void setCreate(kind);
    },
    OUTSIDE_TEXT,
    [setCreate],
  );

  useHotkeys(
    toHotkey(shortcuts.newWorkflow),
    (event) => {
      if (!event.repeat) void router.navigate({ to: "/workflows/new" });
    },
    OUTSIDE_TEXT,
    [router],
  );

  // ⌥0 to ⌥6: the tabs.
  useHotkeys(
    pages.map((page) => toHotkey(page.shortcut)),
    (event) => {
      const page = pages.find((entry) => entry.shortcut.code === event.code);

      if (page) void router.navigate({ to: page.to });
    },
    OUTSIDE_TEXT,
    [router],
  );

  useHotkeys(
    chats.flatMap((_, index) => {
      const shortcut = pinnedChatShortcut(index);

      return shortcut ? [toHotkey(shortcut)] : [];
    }),
    (event) => {
      const index = chats.findIndex((_, at) => pinnedChatShortcut(at)?.code === event.code);
      const pin = parsePinKey(chats[index] ?? "");

      if (pin?.kind === "chat") {
        void router.navigate({ to: "/chats/$chatId", params: { chatId: pin.id } });
      }
    },
    OUTSIDE_TEXT,
    [chats, router],
  );

  return null;
}
