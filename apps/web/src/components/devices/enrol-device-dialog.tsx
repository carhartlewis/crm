import launch16 from "@carbon/icons/es/launch/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { DEVICE_AGENT_DOWNLOAD_URL } from "../../lib/compliance/devices.ts";

const LaunchIcon = carbonIcon(launch16);

/**
 * Enrol a device (spec 9.6): download the agent, which opens Comp AI in the browser to connect
 * (`/device-connect`). Loaded on demand.
 */
export default function EnrolDeviceDialog({ onClose }: { onClose: () => void }) {
  return (
    <ConfirmDialog
      confirmLabel="Done"
      description="The Comp AI agent checks this computer's security settings, such as disk encryption and the firewall, every hour."
      keepLabel="Close"
      onConfirm={onClose}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title="Enrol a device"
    >
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-pretty text-muted-foreground">
          Install the agent on the computer you work on and open it. It opens Comp AI in your
          browser to connect the computer to you.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            nativeButton={false}
            render={
              <a
                aria-label="Download the agent"
                href={DEVICE_AGENT_DOWNLOAD_URL}
                rel="noreferrer"
                target="_blank"
              />
            }
            size="sm"
            variant="outline"
          >
            <LaunchIcon />
            Download the agent
          </Button>
        </div>
      </div>
    </ConfirmDialog>
  );
}
