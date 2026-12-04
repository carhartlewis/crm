import checkmarkOutline16 from "@carbon/icons/es/checkmark--outline/16.js";
import subtractAlt16 from "@carbon/icons/es/subtract--alt/16.js";
import time16 from "@carbon/icons/es/time/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import { Button } from "@comp/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@comp/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@comp/ui/components/collapsible";
import { carbonIcon } from "@comp/ui/components/icon";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
  labelOf,
  TRUST_CLAIM_REASON_LABELS,
  TRUST_CLAIM_STATE_LABELS,
} from "../../lib/compliance/labels.ts";
import {
  publishTrustCenterMutation,
  trustCenterQuery,
  trustContentQuery,
  withdrawTrustCenterMutation,
} from "../../lib/compliance/trust-center.ts";
import {
  type ClaimRow,
  type ClaimState,
  type FrameworkClaims,
  frameworkClaims,
  listChanges,
  siteSummary,
} from "../../lib/compliance/trust-rules.ts";
import { counted, shortDate } from "../compliance/sheet-parts.tsx";
import {
  isManager,
  useControls,
  useFrameworks,
  useMembers,
  useTrustClaims,
} from "../compliance/use-compliance.ts";
import { ControlLink, VendorLogo } from "../compliance/visuals.tsx";
import { SettingsCard } from "../settings/settings-card.tsx";

/** Each claim state's icon: the shape carries it, never a hue (spec 4.9). */
const CLAIM_ICONS = {
  shown: carbonIcon(checkmarkOutline16),
  lost: carbonIcon(warning16),
  eligible: carbonIcon(time16),
  ineligible: carbonIcon(subtractAlt16),
} as const satisfies Record<ClaimState, ReturnType<typeof carbonIcon>>;

const onError = (error: Error) => toast.error(error.message);

/**
 * Settings → Trust center (spec 9.7): what the public site shows and what a publish would
 * change. Claims per framework (eligible, shown, lost), the subprocessors and policies, the
 * stale state, and Publish and Withdraw for owners and admins. The hub keeps the claims and
 * marks the site stale; nothing here is kept by hand.
 */
export function TrustCenterSettings({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const { data: state } = useSuspenseQuery(trustCenterQuery(workspaceId));
  const { data: next } = useSuspenseQuery(trustContentQuery(workspaceId));
  const { rows: frameworks } = useFrameworks(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: claims } = useTrustClaims(workspaceId);
  const { roleOf, nameOf } = useMembers(workspaceId);
  const canManage = isManager(roleOf(userId));
  const [withdrawing, setWithdrawing] = useState(false);
  const live = state.status === "published" ? state.live : null;
  const byFramework = frameworkClaims({ frameworks, controls, claims, live });
  const summary = siteSummary(state, byFramework);

  const publish = useMutation({
    ...publishTrustCenterMutation,
    onSuccess: ({ revision }) => toast.success(`Trust center published · revision ${revision}`),
    onError,
  });

  const withdraw = useMutation({
    ...withdrawTrustCenterMutation,
    onSuccess: () => {
      setWithdrawing(false);
      toast.success("Trust center withdrawn");
    },
    onError,
  });

  const published = state.status === "published";

  const hint = published
    ? summary.stale
      ? `Changed since ${state.stale_at ? shortDate(state.stale_at) : "it was published"}. Publish to show the new claims, subprocessors and policies.`
      : `Published ${shortDate(state.published_at)}${nameOf(state.published_by_id) ? ` by ${nameOf(state.published_by_id)}` : ""}.`
    : state.status === "withdrawn"
      ? `Withdrawn ${shortDate(state.withdrawn_at)}. Publish to show it again.`
      : "Publish to show your passing controls, subprocessors and policies.";

  return (
    <>
      <SettingsCard
        action={
          canManage ? (
            <>
              {published ? (
                <Button onClick={() => setWithdrawing(true)} size="sm" variant="outline">
                  Withdraw
                </Button>
              ) : null}
              <Button
                disabled={published && !summary.stale}
                loading={publish.isPending}
                onClick={() => publish.mutate({ workspaceId })}
                size="sm"
              >
                {published ? "Publish changes" : "Publish"}
              </Button>
            </>
          ) : null
        }
        description={summary.label}
        hint={canManage ? hint : `${hint} Owners and admins publish it.`}
        title="Your trust center"
      >
        <p className="text-pretty text-muted-foreground">
          It shows each framework's passing controls, the subprocessors you share data with and your
          published policies. A claim that stops passing while the site shows it is lost, and a
          workflow can tell you.
        </p>
      </SettingsCard>

      <section aria-label="Claims" className="flex flex-col gap-2">
        <h2 className="font-medium text-sm">Claims</h2>
        {byFramework.length === 0 ? (
          <p className="text-pretty text-muted-foreground text-sm">
            No framework yet. Add one in Frameworks to claim its passing controls.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {byFramework.map((entry) => (
              <li key={entry.framework.id}>
                <FrameworkClaimsCard entry={entry} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <ContentList
        empty="No subprocessors. Mark a vendor as a subprocessor to list it."
        id={(entry) => entry.vendor_id}
        live={live?.subprocessors ?? null}
        next={next.subprocessors}
        render={(entry) => (
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex shrink-0">
              <VendorLogo size="xs" vendor={entry} />
            </span>
            <span className="truncate select-text">{entry.name}</span>
            {entry.domain ? (
              <span className="truncate text-muted-foreground select-text">{entry.domain}</span>
            ) : null}
          </span>
        )}
        title="Subprocessors"
      />

      <ContentList
        empty="No published policies yet."
        id={(entry) => entry.policy_id}
        live={live?.policies ?? null}
        next={next.policies}
        render={(entry) => (
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate select-text">{entry.name}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {shortDate(entry.published_at)}
            </span>
          </span>
        )}
        title="Policies"
      />

      <ConfirmDialog
        confirmLabel="Withdraw trust center"
        description="The public site stops showing your claims, subprocessors and policies. Publish brings it back."
        error={withdraw.error?.message}
        onConfirm={() => withdraw.mutate({ workspaceId })}
        onOpenChange={setWithdrawing}
        open={withdrawing}
        pending={withdraw.isPending}
        title="Withdraw the trust center?"
      />
    </>
  );
}

/** "12 eligible · 10 shown · 1 lost". */
function claimLine(entry: FrameworkClaims) {
  return [
    `${entry.eligible} of ${entry.rows.length} eligible`,
    `${entry.shown} shown`,
    ...(entry.lost > 0 ? [`${entry.lost} lost`] : []),
  ].join(" · ");
}

/** One framework's claims: lost ones always, the rest behind Show all. */
function FrameworkClaimsCard({ entry }: { entry: FrameworkClaims }) {
  const lost = entry.rows.filter((row) => row.state === "lost");
  const rest = entry.rows.filter((row) => row.state !== "lost");

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{entry.framework.name}</CardTitle>
        <CardDescription>
          {entry.framework.status === "archived"
            ? `Archived · ${claimLine(entry)}`
            : claimLine(entry)}
        </CardDescription>
      </CardHeader>
      {entry.rows.length > 0 ? (
        <CardContent>
          {lost.length > 0 ? <ClaimList rows={lost} /> : null}
          {rest.length > 0 ? (
            <Collapsible>
              <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
                {`Show ${counted(rest.length, "other control")}`}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ClaimList rows={rest} />
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function ClaimList({ rows }: { rows: readonly ClaimRow[] }) {
  return (
    <ul className="flex flex-col">
      {rows.map((row) => (
        <li className="flex h-8 min-w-0 items-center gap-3" key={row.claim.id}>
          <span className="flex w-20 shrink-0">
            {row.control ? <ControlLink id={row.control.id} scfId={row.control.scf_id} /> : null}
          </span>
          <span className="min-w-0 flex-1 truncate select-text">{row.control?.name ?? ""}</span>
          <ClaimStateMark row={row} />
        </li>
      ))}
    </ul>
  );
}

/** A claim's state as an icon and a word; a lost or ineligible one says why. */
function ClaimStateMark({ row }: { row: ClaimRow }) {
  const Icon = CLAIM_ICONS[row.state];

  const word =
    row.state === "lost" || row.state === "ineligible"
      ? `${labelOf(TRUST_CLAIM_STATE_LABELS, row.state)} · ${labelOf(TRUST_CLAIM_REASON_LABELS, row.claim.reason)}`
      : labelOf(TRUST_CLAIM_STATE_LABELS, row.state);

  return (
    <span
      className="flex w-48 shrink-0 items-center gap-1.5 data-[muted]:text-muted-foreground"
      data-muted={row.state === "ineligible" || undefined}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{word}</span>
    </span>
  );
}

/**
 * A list the site shows, as a publish would show it: what it adds is marked New, and what it
 * takes off is listed after, marked Leaves on publish.
 */
function ContentList<T>({
  title,
  empty,
  live,
  next,
  id,
  render,
}: {
  title: string;
  empty: string;
  /** What the site shows; null while it shows nothing. */
  live: readonly T[] | null;
  next: readonly T[];
  id: (entry: T) => string;
  render: (entry: T) => ReactNode;
}) {
  const changes = listChanges(live ?? [], next, id);
  const added = new Set(changes.added.map(id));

  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className="font-medium text-sm">{title}</h2>
      {next.length === 0 && changes.removed.length === 0 ? (
        <p className="text-pretty text-muted-foreground text-sm">{empty}</p>
      ) : (
        <Card size="sm">
          <CardContent>
            <ul className="flex flex-col">
              {next.map((entry) => (
                <li className="flex h-8 min-w-0 items-center gap-3" key={id(entry)}>
                  <span className="min-w-0 flex-1">{render(entry)}</span>
                  {live !== null && added.has(id(entry)) ? (
                    <span className="shrink-0 text-muted-foreground">New</span>
                  ) : null}
                </li>
              ))}
              {changes.removed.map((entry) => (
                <li
                  className="flex h-8 min-w-0 items-center gap-3 text-muted-foreground"
                  key={id(entry)}
                >
                  <span className="min-w-0 flex-1">{render(entry)}</span>
                  <span className="shrink-0">Leaves on publish</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
