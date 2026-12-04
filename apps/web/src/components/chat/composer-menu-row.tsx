import attachment from "@carbon/icons/es/attachment/16.js";
import plug from "@carbon/icons/es/plug/16.js";
import time from "@carbon/icons/es/time/16.js";
import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import { carbonIcon } from "@comp/ui/components/icon";

const Attachment = carbonIcon(attachment);
const Plug = carbonIcon(plug);
const Time = carbonIcon(time);
const Chevron = carbonIcon(chevronRight);

export const UPLOAD_ACTION = "Upload a file";
export const CONNECTIONS_ACTION = "Connections";

export interface ComposerApp {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly logo?: string | null | undefined;
  readonly key?: string;
  readonly open?: (position: number) => void;
}

export function ComposerMenuRow({ item, app }: { item: string; app?: ComposerApp | undefined }) {
  const Icon =
    item === UPLOAD_ACTION ? Attachment : app || item === CONNECTIONS_ACTION ? Plug : Time;

  return (
    <span className="flex w-full min-w-0 items-center gap-2.5">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/60 text-muted-foreground">
        {app?.logo ? (
          <img alt="" src={app.logo} width={16} height={16} className="size-4 object-contain" />
        ) : (
          <Icon />
        )}
      </span>
      <span className="truncate text-foreground">{app?.name ?? item}</span>
      {app && <span className="min-w-0 truncate text-muted-foreground">{app.description}</span>}
      {item === CONNECTIONS_ACTION && (
        <Chevron className="ml-auto shrink-0 text-muted-foreground" />
      )}
    </span>
  );
}
