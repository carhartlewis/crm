import { chatTitleError, folderNameError } from "@comp/core/chat";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { deleteChatsMutation, updateChatMutation } from "../../lib/chats.ts";
import { useShownPathname } from "../../lib/shown-path.ts";
import type { ChatMenuRequest } from "./chat-menu.tsx";
import { NameDialog } from "./name-dialog.tsx";
import type { ChatsApi } from "./use-chats.ts";

/**
 * Every dialog a chat list opens: what a chat's `…` menu asks for, plus the folder dialogs of the
 * sidebar and the selection's dialogs on Overview.
 */
export type ChatDialog =
  | ChatMenuRequest
  | { readonly kind: "new-folder-empty" }
  | { readonly kind: "rename-folder"; readonly id: string; readonly name: string }
  /** A new folder holding the selected chats. */
  | { readonly kind: "new-folder-for"; readonly chatIds: readonly string[] }
  /** Delete the selected chats. */
  | { readonly kind: "delete-chats"; readonly chatIds: readonly string[] };

export interface ChatDialogsProps {
  readonly dialog: ChatDialog;
  readonly api: ChatsApi;
  readonly workspaceId: string;
  readonly onClose: () => void;
  /** Runs once the dialog's change is made, before it closes (Overview clears its selection). */
  readonly onDone?: () => void;
}

const FOLDER_DESCRIPTION = "Folders are yours: teammates don't see them.";

/** The dialog a chat list has open: rename a chat or a folder, make a folder, or delete chats. */
export function ChatDialogs({ dialog, api, workspaceId, onClose, onDone }: ChatDialogsProps) {
  const updateChat = useMutation(updateChatMutation);
  const done = () => onDone?.();

  switch (dialog.kind) {
    case "rename":
      return (
        <NameDialog
          onClose={onClose}
          title="Rename chat"
          label="Title"
          action="Rename"
          initial={dialog.chat.title}
          validate={chatTitleError}
          onSave={async (title) => {
            await updateChat.mutateAsync({ workspaceId, id: dialog.chat.id, title });
            done();
          }}
        />
      );
    case "new-folder":
    case "new-folder-empty":
    case "new-folder-for":
      return (
        <NameDialog
          onClose={onClose}
          title="New folder"
          description={FOLDER_DESCRIPTION}
          label="Name"
          action="Create folder"
          validate={folderNameError}
          onSave={async (name) => {
            api.addFolder(name, folderChats(dialog));
            done();
          }}
        />
      );
    case "rename-folder":
      return (
        <NameDialog
          onClose={onClose}
          title="Rename folder"
          label="Name"
          action="Rename"
          initial={dialog.name}
          validate={folderNameError}
          onSave={async (name) => {
            api.renameFolder(dialog.id, name);
            done();
          }}
        />
      );
    case "delete":
    case "delete-chats":
      return (
        <DeleteChatsDialog
          api={api}
          workspaceId={workspaceId}
          chatIds={dialog.kind === "delete" ? [dialog.chat.id] : dialog.chatIds}
          onClose={onClose}
          onDone={done}
        />
      );
    default:
      return null;
  }
}

function folderChats(
  dialog: Extract<ChatDialog, { kind: "new-folder" | "new-folder-empty" | "new-folder-for" }>,
) {
  if (dialog.kind === "new-folder") return [dialog.chat.id];

  return dialog.kind === "new-folder-for" ? dialog.chatIds : [];
}

/** The question before deleting chats: one names its chat, several give their count. */
export function deleteChatsCopy(titles: readonly string[]) {
  const [only] = titles;

  if (titles.length === 1 && only !== undefined) {
    return {
      title: "Delete this chat?",
      description: `“${only}” and its messages will be deleted. This can't be undone.`,
      confirm: "Delete chat",
    };
  }

  return {
    title: `Delete ${titles.length} chats?`,
    description: "These chats and their messages will be deleted. This can't be undone.",
    confirm: `Delete ${titles.length} chats`,
  };
}

/**
 * Deletes the chats in one transaction once confirmed, then drops them from the sidebar layout
 * in one save. A chat on screen is left first, for Overview.
 */
function DeleteChatsDialog({
  api,
  workspaceId,
  chatIds,
  onClose,
  onDone,
}: {
  api: ChatsApi;
  workspaceId: string;
  chatIds: readonly string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const shown = useShownPathname();

  // `forgetChats` reads the layout when it runs, so this holds after the dialog unmounts.
  const remove = useMutation({
    ...deleteChatsMutation,
    onSuccess: (_result, { ids }) => api.forgetChats(ids),
  });

  // Read once: the rows leave the list as soon as the delete starts.
  const [copy] = useState(() =>
    deleteChatsCopy(chatIds.map((id) => api.chatById(id)?.title ?? "This chat")),
  );

  const confirm = async () => {
    // Leaving the chat unmounts this dialog: a failure then shows as a toast, not in it.
    const leaving = chatIds.some((id) => shown === `/chats/${id}`);

    if (leaving) void navigate({ to: "/" });

    try {
      await remove.mutateAsync({ workspaceId, ids: chatIds });
    } catch (error) {
      if (leaving && error instanceof Error) toast.error(error.message);

      return;
    }

    onDone();
    onClose();
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={copy.title}
      description={copy.description}
      confirmLabel={copy.confirm}
      pending={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => void confirm()}
    />
  );
}
