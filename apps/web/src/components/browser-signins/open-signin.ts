import { useLiveQuery } from "@tanstack/react-db";
import { browserSigninsCollection } from "../../lib/compliance/browser-signins.ts";
import { useSignInAgain } from "./signin-lost-notifier.tsx";

/**
 * Opens a sign-in's chat by its id, as a native notice does (ADR 0061): true when it knew the
 * sign-in. The sign-ins sync with the hook's first use; it lives apart from the notifier, which
 * keeps the collection out of the shell's chunk.
 */
export function useOpenSignin(userId: string, workspaceId: string) {
  const signInAgain = useSignInAgain(userId, workspaceId);

  const signins =
    useLiveQuery({ query: (q) => q.from({ signin: browserSigninsCollection(workspaceId) }) })
      .data ?? [];

  return (signinId: string) => {
    const signin = signins.find((candidate) => candidate.id === signinId);

    if (signin) signInAgain(signin);

    return signin !== undefined;
  };
}
