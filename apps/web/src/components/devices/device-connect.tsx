import { Button } from "@comp/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@comp/ui/components/card";
import { useMutation } from "@tanstack/react-query";
import { ownPerson } from "../../lib/compliance/device-rules.ts";
import { type ConnectParamsResult, connectCallbackUrl } from "../../lib/device-connect.ts";
import { startEnrolmentMutation } from "../../lib/compliance/devices.ts";
import { useWorkspaces } from "../../lib/workspace-directory.ts";
import { usePeople } from "../compliance/use-compliance.ts";

/** A page that can only explain: a bad link, or a viewer who can't enrol here. */
function Notice({ title, description }: { title: string; description: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
    </Card>
  );
}

/**
 * Connects the device the agent names to the viewer's own person (spec 9.6). Connect asks the
 * API for a one-time code bound to the agent's PKCE challenge and hands it to the agent's
 * loopback callback on this computer, which trades it, with its verifier, for its own token.
 */
export function DeviceConnect({
  request,
  userId,
  workspaceId,
}: {
  request: ConnectParamsResult;
  userId: string;
  workspaceId: string;
}) {
  const { rows: people } = usePeople(workspaceId);
  const workspace = useWorkspaces(workspaceId).find((entry) => entry.id === workspaceId);

  const enrol = useMutation({
    ...startEnrolmentMutation,
    onSuccess: (enrolment) => {
      if (request.ok) {
        window.location.assign(
          connectCallbackUrl({
            port: request.params.port,
            code: enrolment.code,
            state: request.params.state,
          }),
        );
      }
    },
  });

  if (!request.ok) {
    return (
      <Notice
        description={
          request.reason === "missing"
            ? "This link is missing what the agent sends. Open the agent and connect again."
            : "This link isn't one the agent made. Open the agent and connect again."
        }
        title="This link can't connect a device"
      />
    );
  }

  if (!ownPerson(people, userId)) {
    return (
      <Notice
        description="Devices belong to people, and this workspace has no person for your account yet. Ask an owner or admin to add you on People, then connect again."
        title="You're not on People yet"
      />
    );
  }

  const { name, challenge } = request.params;

  if (enrol.isSuccess) {
    return (
      <Notice
        description="The agent finishes connecting and runs its first checks. You can close this tab."
        title={`${name} is connecting`}
      />
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{`Connect ${name}`}</CardTitle>
        <CardDescription>
          {`The agent on ${name} checks its disk encryption, screen lock, password policy, firewall and antivirus every hour, for ${workspace?.name ?? "this workspace"}. Connect only a computer you use.`}
        </CardDescription>
      </CardHeader>
      {enrol.error ? (
        <CardContent>
          <p className="text-pretty text-muted-foreground select-text" role="alert">
            {enrol.error.message}
          </p>
        </CardContent>
      ) : null}
      <CardFooter>
        <div className="flex w-full justify-end">
          <Button
            loading={enrol.isPending || enrol.isSuccess}
            onClick={() => enrol.mutate({ codeChallenge: challenge })}
            size="sm"
          >
            Connect device
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}
