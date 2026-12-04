import chatIcon from "@carbon/icons/es/chat/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import type { ReactNode } from "react";
import { PaneHandle } from "./editor-pane-handle.tsx";
import { paneStore } from "./pane-resize.ts";

const ChatIcon = carbonIcon(chatIcon);

export function EditorChatPane({
  split,
  visible,
  label,
  openLabel,
  children,
}: {
  split: boolean;
  visible: boolean;
  label: string;
  openLabel: string;
  children: ReactNode;
}) {
  return (
    <>
      <section
        aria-label={label}
        hidden={!visible}
        className={
          split
            ? "@container/chat flex min-h-0 overflow-hidden w-(--workflow-chat-width) max-w-1/2 min-w-0 shrink-0 flex-col in-data-chat-resizing:max-w-none"
            : "flex min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        {split && (
          <Button
            aria-label={openLabel}
            title={openLabel}
            variant="ghost"
            size="icon"
            className="mx-auto mt-2 @3xs/chat:hidden"
            onClick={() => paneStore.setCollapsed("chat", false)}
          >
            <ChatIcon />
          </Button>
        )}
        <div
          className={
            split ? "hidden min-h-0 flex-1 flex-col @3xs/chat:flex" : "flex min-h-0 flex-1 flex-col"
          }
        >
          {children}
        </div>
      </section>
      {split && <PaneHandle pane="chat" label="Resize the chat" />}
    </>
  );
}
