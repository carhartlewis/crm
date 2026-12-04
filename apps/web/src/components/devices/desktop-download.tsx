import launch16 from "@carbon/icons/es/launch/16.js";
import { DESKTOP_DOWNLOAD_URL } from "@comp/core/desktop";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";

const LaunchIcon = carbonIcon(launch16);

/**
 * A link to the newest desktop app release, as an outline button. Only a browser shows it: the
 * desktop app is Comp AI itself, with device checks (ADR 0056).
 */
export function DesktopDownloadLink() {
  return (
    <Button
      nativeButton={false}
      render={
        <a
          aria-label="Download Comp AI for desktop"
          href={DESKTOP_DOWNLOAD_URL}
          rel="noreferrer"
          target="_blank"
        />
      }
      size="sm"
      variant="outline"
    >
      <LaunchIcon />
      Download Comp AI for desktop
    </Button>
  );
}
