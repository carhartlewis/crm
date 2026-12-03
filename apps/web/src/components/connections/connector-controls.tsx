import add from "@carbon/icons/es/add/16.js";
import checkmark from "@carbon/icons/es/checkmark/16.js";
import { Badge } from "@comp/ui/components/badge";
import { Button } from "@comp/ui/components/button";
import { DropdownMenuTrigger } from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";

const AddIcon = carbonIcon(add);
const CheckIcon = carbonIcon(checkmark);

export function ConnectorStatus({ installed }: { installed: boolean }) {
  return installed ? (
    <Badge variant="secondary" className="shrink-0">
      <CheckIcon />
      Installed
    </Badge>
  ) : (
    <Badge variant="outline" className="shrink-0">
      <AddIcon />
      Not installed
    </Badge>
  );
}

export function ConnectorMenuTrigger({
  installed,
  name,
  loading,
}: {
  installed: boolean;
  name: string;
  loading: boolean;
}) {
  return (
    <DropdownMenuTrigger
      render={
        <Button
          variant={installed ? "success" : "secondary"}
          size="icon"
          aria-label={installed ? `${name} settings` : `Connect ${name}`}
          loading={loading}
        />
      }
    >
      {installed ? <CheckIcon /> : <AddIcon />}
    </DropdownMenuTrigger>
  );
}
