import { Button } from "@comp/ui/components/button";
import { Tabs, TabsList, TabsTrigger } from "@comp/ui/components/tabs";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  canChooseUpdateTrack,
  checkForUpdatesMutation,
  describeDesktopUpdate,
  installDesktopUpdate,
  setUpdateTrackMutation,
  useDesktopUpdate,
} from "../../lib/desktop-updates.ts";
import { SettingsCard } from "./settings-card.tsx";

const TRACKS = [
  { value: "stable", label: "Stable" },
  { value: "nightly", label: "Nightly" },
] as const;

/** The desktop app's version and updates; absent in a browser, where the web app is always current. */
export function DesktopUpdateSettings() {
  const update = useDesktopUpdate();

  const check = useMutation({
    ...checkForUpdatesMutation,
    onError: (error) => toast.error(error.message),
  });

  const track = useMutation({
    ...setUpdateTrackMutation,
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
      <div className="flex flex-col gap-3">
        {update.status !== "disabled" && canChooseUpdateTrack() ? (
          <div className="flex flex-col gap-2">
            <Tabs
              value={update.track}
              onValueChange={(value) => {
                const chosen = TRACKS.find((option) => option.value === value);

                if (chosen) track.mutate(chosen.value);
              }}
            >
              <TabsList aria-label="Update track">
                {TRACKS.map((option) => (
                  <TabsTrigger key={option.value} value={option.value}>
                    {option.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <p className="text-pretty text-muted-foreground">
              {update.track === "nightly"
                ? "Nightly builds bring the latest changes a few times a day, and may break."
                : "Stable releases have run as Nightly first."}
            </p>
          </div>
        ) : null}
        <p className="text-pretty text-muted-foreground" aria-live="polite">
          {describeDesktopUpdate(update)}
        </p>
      </div>
    </SettingsCard>
  );
}
