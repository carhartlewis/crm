import checkmarkOutline16 from "@carbon/icons/es/checkmark--outline/16.js";
import circleDash16 from "@carbon/icons/es/circle-dash/16.js";
import screen16 from "@carbon/icons/es/screen/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import type { CaptureVerification } from "@comp/core/api";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  captureExportUrl,
  captureQuery,
  verifyCaptureMutation,
} from "../../lib/compliance/captures.ts";

const CaptureIcon = carbonIcon(screen16);

const CHECK_ICONS = {
  pass: carbonIcon(checkmarkOutline16),
  fail: carbonIcon(warning16),
  missing: carbonIcon(circleDash16),
} as const;

const CHECK_LABELS = {
  original: "Screenshot",
  stamped: "Stamped PDF",
  manifest: "Manifest",
  timestamp: "Timestamp",
} as const;

const STATUS_WORDS = { pass: "matches", fail: "changed", missing: "none" } as const;

/** `2026-12-04 09:59 UTC`: the time a capture was taken, as its stamp says it. */
const utcMinute = (value: string) => `${value.slice(0, 16).replace("T", " ")} UTC`;

/**
 * What a proof's browser capture is (ADR 0058): when and where the browser took it, Verify (every
 * hash and the timestamp against the record) and the audit package for an auditor. The proof's
 * own File link opens the stamped PDF.
 */
export function CaptureProof({ captureId }: { captureId: string }) {
  const capture = useQuery(captureQuery(captureId));

  const verify = useMutation({
    ...verifyCaptureMutation,
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="flex min-w-0 flex-col gap-1 text-muted-foreground text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex shrink-0 items-center gap-1 select-none">
          <CaptureIcon aria-hidden className="size-3.5" />
          Browser capture
        </span>
        {capture.data ? (
          <>
            <span className="shrink-0 tabular-nums select-text">
              {utcMinute(capture.data.captured_at)}
            </span>
            <a
              className="min-w-0 flex-1 truncate select-text pointer-fine:hover:underline"
              href={capture.data.url}
              rel="noreferrer"
              target="_blank"
              title={capture.data.url}
            >
              {capture.data.url}
            </a>
          </>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        <Button
          loading={verify.isPending}
          onClick={() => verify.mutate(captureId)}
          size="xs"
          variant="ghost"
        >
          Verify
        </Button>
        <a
          className="shrink-0 select-none pointer-fine:hover:underline"
          download
          href={captureExportUrl(captureId)}
        >
          Audit package
        </a>
      </div>
      {verify.data ? <VerifyResult result={verify.data} /> : null}
    </div>
  );
}

/** Each check as an icon and a word, never a hue. */
function VerifyResult({ result }: { result: CaptureVerification }) {
  return (
    <ul
      aria-label={result.ok ? "Capture verified" : "Capture changed"}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
    >
      <li className="shrink-0 font-medium text-foreground">
        {result.ok ? "Verified" : "Does not match"} {utcMinute(result.verified_at)}
      </li>
      {result.checks.map((check) => {
        const Icon = CHECK_ICONS[check.status];

        return (
          <li className="flex shrink-0 items-center gap-1" key={check.check} title={check.detail}>
            <Icon aria-hidden className="size-3.5" />
            {CHECK_LABELS[check.check]} {STATUS_WORDS[check.status]}
          </li>
        );
      })}
    </ul>
  );
}
