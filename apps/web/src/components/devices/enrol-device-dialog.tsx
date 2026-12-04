import copy16 from "@carbon/icons/es/copy/16.js";
import launch16 from "@carbon/icons/es/launch/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { pairingChallenge, pairingError } from "../../lib/compliance/device-rules.ts";
import { DEVICE_AGENT_DOWNLOAD_URL, startEnrolmentMutation } from "../../lib/compliance/devices.ts";
import { TextField } from "../text-field.tsx";

const CopyIcon = carbonIcon(copy16);
const LaunchIcon = carbonIcon(launch16);

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * Enrol a device (spec 9.6): download the agent, then either let it open Comp AI to connect
 * (`/device-connect`), or paste the pairing code it shows here and paste the enrolment code back
 * into it. The code works once, for ten minutes, and only for the agent that showed the pairing
 * code. Loaded on demand; mounted while open, so each enrolment starts clean.
 */
export default function EnrolDeviceDialog({ onClose }: { onClose: () => void }) {
  const enrol = useMutation(startEnrolmentMutation);

  const form = useForm({
    defaultValues: { pairing: "" },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      const codeChallenge = pairingChallenge(value.pairing);

      if (codeChallenge) await enrol.mutateAsync({ codeChallenge }).catch(() => undefined);
    },
  });

  const enrolment = enrol.data;

  const copyCode = () =>
    void navigator.clipboard
      .writeText(enrolment?.code ?? "")
      .then(() => toast("Enrolment code copied"))
      .catch(() => toast.error("The code couldn't be copied"));

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel={enrolment ? "Done" : "Get enrolment code"}
          description="The Comp AI agent checks this computer's disk encryption, screen lock, password policy, firewall and antivirus every hour."
          error={enrol.error?.message}
          form
          keepLabel={enrolment ? "Close" : "Cancel"}
          onConfirm={() => (enrolment ? onClose() : void form.handleSubmit())}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title="Enrol a device"
        >
          <ol className="flex min-w-0 flex-col gap-4">
            <li className="flex min-w-0 flex-col gap-2">
              <p className="font-medium">1. Download the agent</p>
              <p className="text-pretty text-muted-foreground">
                Install it on the computer you work on and open it. It opens Comp AI in your browser
                to connect.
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
            </li>
            <li className="flex min-w-0 flex-col gap-2">
              <p className="font-medium">2. Or connect it by hand</p>
              {enrolment ? (
                <>
                  <p className="text-pretty text-muted-foreground">
                    Paste this enrolment code into the agent for {enrolment.workspace.name}. It
                    works once, until {clock.format(new Date(enrolment.expires_at))}.
                  </p>
                  <div className="flex min-w-0 items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 font-mono text-xs select-text">
                      {enrolment.code}
                    </code>
                    <Button onClick={copyCode} size="sm" type="button" variant="outline">
                      <CopyIcon />
                      Copy
                    </Button>
                  </div>
                </>
              ) : (
                <form.Field
                  name="pairing"
                  validators={{ onDynamic: ({ value }) => pairingError(value) }}
                >
                  {(field) => (
                    <TextField
                      autoComplete="off"
                      description="When the agent can't open a browser, it shows a pairing code instead."
                      field={field}
                      label="Pairing code"
                      placeholder="Paste the code the agent shows"
                      spellCheck={false}
                    />
                  )}
                </form.Field>
              )}
            </li>
          </ol>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}
