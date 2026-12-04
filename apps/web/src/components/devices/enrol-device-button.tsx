import { Button } from "@comp/ui/components/button";
import { preloadable } from "@comp/ui/lib/preloadable";
import { useState } from "react";
import { ownPerson } from "../../lib/compliance/device-rules.ts";
import { EntityAction } from "@comp/ui/patterns/entity-sheet";
import { usePeople } from "../compliance/use-compliance.ts";

const EnrolDeviceDialog = preloadable(() => import("./enrol-device-dialog.tsx"));

/**
 * Enrol a device, for the viewer's own computer: a member enrols devices only for themselves, so
 * a viewer with no person in the workspace sees nothing. `inSheet` uses a sheet's outline action.
 */
export function EnrolDeviceButton({
  userId,
  workspaceId,
  inSheet = false,
}: {
  userId: string;
  workspaceId: string;
  inSheet?: boolean;
}) {
  const { rows: people } = usePeople(workspaceId);
  const [open, setOpen] = useState(false);

  if (!ownPerson(people, userId)) return null;

  const warm = () => void EnrolDeviceDialog.preload();

  return (
    <>
      {inSheet ? (
        <EntityAction onClick={() => setOpen(true)} onFocus={warm} onPointerEnter={warm}>
          Enrol a device
        </EntityAction>
      ) : (
        <Button onClick={() => setOpen(true)} onFocus={warm} onPointerEnter={warm} size="sm">
          Enrol a device
        </Button>
      )}
      {open ? <EnrolDeviceDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
