import { Button } from "@crm/ui/components/button";
import { Card, CardContent, CardTitle, CardDescription } from "@crm/ui/components/card";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { slackConnectionMutation } from "../../lib/connections.ts";

export function SlackCard({ connected }: { connected: boolean }) {
  const change = useMutation({
    ...slackConnectionMutation,
    onError: (e) => toast.error(e.message),
  });

  return (
    <Card>
      <CardContent>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>Slack</CardTitle>
            <CardDescription>
              Message CRM in Slack and approve changes in the thread.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            loading={change.isPending}
            onClick={() => change.mutate(connected)}
          >
            {connected ? "Disconnect" : "Connect Slack"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
