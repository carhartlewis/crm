import checkmarkOutline16 from "@carbon/icons/es/checkmark--outline/16.js";
import circleDash16 from "@carbon/icons/es/circle-dash/16.js";
import subtractAlt16 from "@carbon/icons/es/subtract--alt/16.js";
import time16 from "@carbon/icons/es/time/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import { DEVICE_CHECK_STATUSES, type DeviceCheckStatus, isOneOf } from "@comp/core/compliance";
import { carbonIcon } from "@comp/ui/components/icon";
import { EmptyCellDash } from "@comp/ui/patterns/empty-cell";
import type { DeviceState as DeviceStateValue } from "../../lib/compliance/device-rules.ts";
import {
  DEVICE_CHECK_STATUS_LABELS,
  DEVICE_STATE_LABELS,
  labelOf,
} from "../../lib/compliance/labels.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { relativeTime } from "../../lib/record-format.ts";

const PassIcon = carbonIcon(checkmarkOutline16);
const FailIcon = carbonIcon(warning16);
const UnknownIcon = carbonIcon(circleDash16);
const StaleIcon = carbonIcon(time16);
const RemovedIcon = carbonIcon(subtractAlt16);

/** Each state's icon: the shape carries it, never a hue (spec 4.9). */
const STATE_ICONS = {
  pass: PassIcon,
  fail: FailIcon,
  unknown: UnknownIcon,
  stale: StaleIcon,
  removed: RemovedIcon,
} as const satisfies Record<DeviceStateValue, ReturnType<typeof carbonIcon>>;

const CHECK_ICONS = {
  pass: PassIcon,
  fail: FailIcon,
  unknown: UnknownIcon,
} as const satisfies Record<DeviceCheckStatus, ReturnType<typeof carbonIcon>>;

/** An icon and a word on one line that truncates; muted when it needs nothing. */
function IconWord({
  Icon,
  children,
  muted,
}: {
  Icon: ReturnType<typeof carbonIcon>;
  children: string;
  muted: boolean;
}) {
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 data-[muted]:text-muted-foreground"
      data-muted={muted || undefined}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A device as a whole: Passing, Failing, Not checked, Stale or Removed. */
export function DeviceStateMark({ state }: { state: DeviceStateValue }) {
  return (
    <IconWord Icon={STATE_ICONS[state]} muted={state === "removed"}>
      {labelOf(DEVICE_STATE_LABELS, state)}
    </IconWord>
  );
}

/** One check's result: Pass, Fail or Unknown. */
export function CheckStatusMark({ status }: { status: string }) {
  return (
    <IconWord
      Icon={isOneOf(DEVICE_CHECK_STATUSES, status) ? CHECK_ICONS[status] : UnknownIcon}
      muted={status === "unknown"}
    >
      {labelOf(DEVICE_CHECK_STATUS_LABELS, status)}
    </IconWord>
  );
}

/** A check-in as "2h ago", or a dash before the first. */
export function CheckInTime({ value }: { value: string | null }) {
  const now = useMinuteClock();
  const text = relativeTime(value, now);

  if (!text) return <EmptyCellDash />;

  return (
    <span className="block min-w-0 truncate text-muted-foreground tabular-nums" title={value ?? ""}>
      {text}
    </span>
  );
}
