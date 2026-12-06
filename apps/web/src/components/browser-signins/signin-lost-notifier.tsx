import { desktopBridge } from "@comp/core/desktop";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { queueFirstMessage, seedNewChat } from "../../lib/chat-api.ts";
import { shouldNotify } from "../../lib/chat-notify.ts";
import { chatsCollection, startChatMutation } from "../../lib/chats.ts";
import type { BrowserSignin } from "../../lib/compliance/browser-signins.ts";
import { lastPermissionMode } from "../../lib/permission-mode.ts";
import { needsNotice, type SigninChange, signinLostNotice } from "../../lib/signin-notify.ts";

/**
 * What the new chat asks the agent: open the sign-in page, so the member signs in there. The
 * desktop app runs the waiting captures as soon as the site's cookies change (ADR 0061).
 */
export const signInAgainPrompt = (signin: Pick<BrowserSignin, "label" | "signin_url">) =>
  `Open ${signin.signin_url} in the browser so I can sign in to ${signin.label} again. My scheduled evidence captures for it are waiting and carry on by themselves once I'm signed in.`;

/**
 * Starts a chat whose browser opens a sign-in's page, so the member signs in again there. The
 * notice and a waiting capture step's Sign in button both use it.
 */
export function useSignInAgain(userId: string, workspaceId: string) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { mutate } = useMutation({
    ...startChatMutation,
    onSuccess: ({ id, sessionId }, { text }) => {
      seedNewChat(queryClient, userId, id, sessionId);
      queueFirstMessage(id, { text, files: [] });
      void navigate({ to: "/chats/$chatId", params: { chatId: id } });
    },
    onError: (error) => toast.error(error.message),
  });

  return (signin: Pick<BrowserSignin, "label" | "signin_url">) =>
    mutate({
      workspaceId,
      userId,
      text: signInAgainPrompt(signin),
      title: `Sign in to ${signin.label}`,
      permissionMode: lastPermissionMode(userId, chatsCollection(workspaceId).toArray),
    });
}

/**
 * Tells a member when their browser sign-in for scheduled captures stops working (ADR 0058): an
 * OS notification while the window is in the background, a toast in front. Either starts a chat
 * whose browser opens the sign-in page; once they sign in there, the desktop app captures the
 * page at once and the waiting runs carry on. A waiting step's reminder shows it again, at most
 * once an hour per sign-in (ADR 0061). The sync loads through a dynamic import, so TanStack DB's
 * sign-in collection stays out of the shell's chunk.
 */
export function SigninLostNotifier({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  // The member and the workspace stay the same for this component (keyed by workspace).
  const signInAgain = useSignInAgain(userId, workspaceId);

  useMountEffect(() => {
    let stop = () => {};
    let stopped = false;

    const open = (signin: BrowserSignin) => signInAgain(signin);

    // In the desktop app, main shows the native notice for sign-ins its captures need, even with
    // the window closed (ADR 0061); a click lands here with the sign-in to open.
    const desktop = desktopBridge()?.signins;

    // When each sign-in's notice last showed, while this app is open.
    const shownAt = new Map<string, number>();

    const tell = (change: SigninChange & { readonly value: BrowserSignin }) => {
      if (!needsNotice(change, userId, shownAt.get(change.value.id), Date.now())) return;

      shownAt.set(change.value.id, Date.now());

      const notice = signinLostNotice(change.value);

      if (shouldNotify(document) && desktop && change.value.runner === "desktop") return;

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

      /** Opens the sign-in a native notice was clicked for, once the sync has it. */
      const openRequested = async () => {
        const signinId = await desktop?.take();

        if (!signinId || stopped) return;

        await collection.preload();

        const signin = collection.get(signinId);

        if (signin) open(signin);
      };

      const unlisten = desktop?.onRequest(() => void openRequested()) ?? (() => {});

      // A click that opened the window asked before this page listened.
      void openRequested();

      stop = () => {
        subscription.unsubscribe();
        unlisten();
      };
    }

    void watch();

    return () => {
      stopped = true;
      stop();
    };
  });

  return null;
}
