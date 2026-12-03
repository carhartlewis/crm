import { useLiveSuspenseQuery } from "@tanstack/react-db";
import { workspaceSettingsCollection } from "../../lib/money.ts";
import copy16 from "@carbon/icons/es/copy/16.js";
import { trackingSnippet } from "@comp/core/tracking";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { Input } from "@comp/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { Suspense } from "react";
import { toast } from "sonner";
import { trackingMutation } from "../../lib/tracking.ts";
import { SettingsCard } from "./settings-card.tsx";

const CopyIcon = carbonIcon(copy16);

type Props = { userId: string; workspaceId: string };

/**
 * Website tracking: turn the snippet on, copy it into the website's `<head>`, or turn it off.
 * Visits then show on matching companies and contacts as "Website activity". It has its own
 * Suspense boundary, so the rest of the page never waits for its key.
 */
export function TrackingSettings(props: Props) {
  return (
    <Suspense fallback={null}>
      <TrackingCard {...props} />
    </Suspense>
  );
}

function TrackingCard({ workspaceId }: Props) {
  const { data } = useLiveSuspenseQuery({
    query: (q) => q.from({ settings: workspaceSettingsCollection(workspaceId) }),
  });

  const key = data[0]?.tracking_key;

  const enable = useMutation({
    ...trackingMutation(workspaceId, "POST"),
    onError: (error) => toast.error(error.message),
  });

  const disable = useMutation({
    ...trackingMutation(workspaceId, "DELETE"),
    onSuccess: () => toast.success("Website tracking is off"),
    onError: (error) => toast.error(error.message),
  });

  const snippet = key ? trackingSnippet(window.location.origin, key) : null;

  const copySnippet = useMutation({
    mutationFn: (text: string) => navigator.clipboard.writeText(text),
    onSuccess: () => toast.success("Snippet copied"),
    onError: () => toast.error("Couldn't copy. Select the snippet and copy it instead."),
  });

  if (!snippet) {
    return (
      <SettingsCard
        action={
          <Button loading={enable.isPending} onClick={() => enable.mutate()} size="sm">
            Turn on
          </Button>
        }
        description="See which companies and contacts visit your website, what they read and where they came from."
        hint="You get a snippet to paste into your website."
        title="Website tracking"
      >
        <p className="text-pretty text-muted-foreground">
          Visitors stay anonymous until your site calls{" "}
          <code className="select-text">crm.identify(email)</code>, such as after a sign-up.
        </p>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard
      action={
        <Button
          loading={disable.isPending}
          onClick={() => disable.mutate()}
          size="sm"
          variant="outline"
        >
          Turn off
        </Button>
      }
      description="Paste this snippet into the <head> of every page on your website."
      hint="Turning it off stops new visits; the ones you have stay."
      title="Website tracking"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Input
          aria-label="Tracking snippet"
          className="min-w-0 flex-1"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={snippet}
        />
        <Button
          loading={copySnippet.isPending}
          onClick={() => copySnippet.mutate(snippet)}
          size="sm"
          variant="outline"
        >
          <CopyIcon />
          Copy
        </Button>
      </div>
      <p className="mt-3 text-pretty text-muted-foreground">
        Call <code className="select-text">crm.identify(email)</code> once a visitor tells you who
        they are, and their visits join that contact and their company.
      </p>
    </SettingsCard>
  );
}
