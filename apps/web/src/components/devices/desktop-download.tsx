import launch16 from "@carbon/icons/es/launch/16.js";
import { DESKTOP_DOWNLOAD_URL } from "@comp/core/desktop";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";

const LaunchIcon = carbonIcon(launch16);

/** What a person does to add a device (ADR 0056): the desktop app checks the computer it runs on. */
export const DESKTOP_DEVICE_HINT =
  "Install the Comp AI desktop app and sign in. It checks the computer's security settings, such as disk encryption and the firewall.";

/** A link to the newest desktop app release, as an outline button. */
export function DesktopDownloadLink() {
  return (
    <Button
      nativeButton={false}
      render={
        <a
          aria-label="Download the desktop app"
          href={DESKTOP_DOWNLOAD_URL}
          rel="noreferrer"
          target="_blank"
        />
      }
      size="sm"
      variant="outline"
    >
      <LaunchIcon />
      Download the desktop app
    </Button>
  );
}
