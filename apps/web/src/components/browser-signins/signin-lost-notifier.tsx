import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { queueFirstMessage, seedNewChat } from "../../lib/chat-api.ts";
import { shouldNotify } from "../../lib/chat-notify.ts";
import { chatsCollection, startChatMutation } from "../../lib/chats.ts";
import type { BrowserSignin } from "../../lib/compliance/browser-signins.ts";
import { lastPermissionMode } from "../../lib/permission-mode.ts";
import { isNewLoss, type SigninChange, signinLostNotice } from "../../lib/signin-notify.ts";

/** What the new chat asks the agent: open the sign-in page, so the member signs in there. */
export const signInAgainPrompt = (signin: Pick<BrowserSignin, "label" | "signin_url">) =>
  `Open ${signin.signin_url} in the browser so I can sign in to ${signin.label} again.`;

/**
 * Tells a member when their browser sign-in for scheduled captures stops working (ADR 0058): an
 * OS notification while the window is in the background, a toast in front. Either starts a chat
 * whose browser opens the sign-in page; once they sign in there, the next capture works and the
 * waiting runs carry on. The sync loads through a dynamic import, so TanStack DB's sign-in
 * collection stays out of the shell's chunk.
 */
export function SigninLostNotifier({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const signInAgain = useMutation({
    ...startChatMutation,
    onSuccess: ({ id, sessionId }, { text }) => {
      seedNewChat(queryClient, userId, id, sessionId);
      queueFirstMessage(id, { text, files: [] });
      void navigate({ to: "/chats/$chatId", params: { chatId: id } });
    },
    onError: (error) => toast.error(error.message),
  });

  // The member, the workspace and `mutate` stay the same for this component (keyed by workspace).
  const { mutate } = signInAgain;

  useMountEffect(() => {
    let stop = () => {};
    let stopped = false;

    const open = (signin: BrowserSignin) =>
      mutate({
        workspaceId,
        userId,
        text: signInAgainPrompt(signin),
        title: `Sign in to ${signin.label}`,
        permissionMode: lastPermissionMode(userId, chatsCollection(workspaceId).toArray),
      });

    const tell = (change: SigninChange & { readonly value: BrowserSignin }) => {
      if (!isNewLoss(change, userId)) return;

      const notice = signinLostNotice(change.value);

      if (
        shouldNotify(document) &&
        "Notification" in globalThis &&
        Notification.permission === "granted"
      ) {
        const shown = new Notification(notice.title, { body: notice.body });

        shown.addEventListener(
          "click",
          () => {
            window.focus();
            shown.close();
            open(change.value);
          },
          { once: true },
        );

        return;
      }

      toast(notice.title, {
        description: notice.body,
        action: { label: "Sign in", onClick: () => open(change.value) },
      });
    };

    async function watch() {
      const { browserSigninsCollection } = await import("../../lib/compliance/browser-signins.ts");

      if (stopped) return;

      const collection = browserSigninsCollection(workspaceId);

      void collection.preload();

      const subscription = collection.subscribeChanges((changes) => {
        for (const change of changes) tell(change);
      });

      stop = () => subscription.unsubscribe();
    }

    void watch();

    return () => {
      stopped = true;
      stop();
    };
  });

  return null;
}
