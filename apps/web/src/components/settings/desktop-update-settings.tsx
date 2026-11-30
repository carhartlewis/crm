import { Button } from "@crm/ui/components/button";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  checkForUpdatesMutation,
  describeDesktopUpdate,
  installDesktopUpdate,
  useDesktopUpdate,
} from "../../lib/desktop-updates.ts";
import { SettingsCard } from "./settings-card.tsx";

/** The desktop app's version and updates; absent in a browser, where the web app is always current. */
export function DesktopUpdateSettings() {
  const update = useDesktopUpdate();

  const check = useMutation({
    ...checkForUpdatesMutation,
    onError: (error) => toast.error(error.message),
  });

  if (!update) return null;

  const busy = update.status === "checking" || update.status === "downloading";

  return (
    <SettingsCard
      title="Desktop app"
      description={`Comp AI ${update.currentVersion}. Updates download in the background.`}
      hint={
        update.checkedAt
          ? `Last checked at ${new Date(update.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
          : undefined
      }
      action={
        update.status === "disabled" ? null : update.status === "downloaded" ? (
          <Button size="sm" onClick={installDesktopUpdate}>
            Restart to update
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            loading={check.isPending || busy}
            onClick={() => check.mutate()}
          >
            Check for updates
          </Button>
        )
      }
    >
      <p className="text-pretty text-muted-foreground" aria-live="polite">
        {describeDesktopUpdate(update)}
      </p>
    </SettingsCard>
  );
}
