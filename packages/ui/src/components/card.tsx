import * as React from "react";
import { cn } from "../lib/utils";
import { BorderBeam } from "@comp/ui/components/border-beam";

/**
 * A card is plain by default. Set `beam` only on a card that holds the action the person should
 * focus on (as the chat composer does); the beam then runs while the card has pointer or keyboard
 * interest, so it stays calm and costs no paint at rest. Card text is chrome and
 * not selectable; mark CRM values inside a card (names, emails, amounts) `select-text`. Card text
 * stays on one line and truncates as the card narrows, never wrapping to new lines: the title and
 * description slots do it, and custom lines in a card use `truncate` (with `min-w-0` in flex or
 * grid). `className` lays out the card from the call site (with `beam`, it sits on the beam frame
 * and the card fills it).
 */
const cardClassName =
  "group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground select-none **:data-[slot=input]:select-text **:data-[slot=textarea]:select-text ring-1 ring-foreground/10 [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl";

type CardProps = React.ComponentProps<"div"> & {
  size?: "default" | "sm";
  beam?: boolean | "continuous";
};

function Card({ beam = false, ...props }: CardProps) {
  return beam ? (
    <BeamCard continuous={beam === "continuous"} {...props} />
  ) : (
    <PlainCard {...props} />
  );
}

export function StackedCard(props: CardProps) {
  return (
    <div className="relative isolate mt-2">
      <div
        aria-hidden="true"
        className="absolute inset-x-2 inset-y-0 -z-10 -translate-y-1.5 rounded-xl border bg-muted"
      />
      <Card {...props} />
    </div>
  );
}

function PlainCard({ className, size = "default", ...props }: Omit<CardProps, "beam">) {
  return (
    <div data-slot="card" data-size={size} className={cn(cardClassName, className)} {...props} />
  );
}

/** Ordinary beam cards follow pointer and focus. A continuous beam stays active at rest. */
function BeamCard({
  continuous,
  className,
  size = "default",
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  ...props
}: Omit<CardProps, "beam"> & { continuous: boolean }) {
  const [interest, setInterest] = React.useState(false);

  return (
    <BorderBeam
      active={continuous || interest}
      duration={continuous ? 6 : undefined}
      data-continuous={continuous || undefined}
      className={className}
    >
      <div
        data-slot="card"
        data-size={size}
        className={cn(cardClassName, "h-full border border-border ring-0")}
        onPointerEnter={(event) => {
          setInterest(true);
          onPointerEnter?.(event);
        }}
        onPointerLeave={(event) => {
          setInterest(false);
          onPointerLeave?.(event);
        }}
        onFocus={(event) => {
          setInterest(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setInterest(false);
          onBlur?.(event);
        }}
        {...props}
      />
    </BorderBeam>
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "min-w-0 truncate font-heading text-base leading-snug font-medium group-data-[size=sm]/card:text-sm",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("min-w-0 truncate text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="card-content" className={cn("px-(--card-spacing)", className)} {...props} />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-xl border-t bg-muted/50 p-(--card-spacing)",
        className,
      )}
      {...props}
    />
  );
}

export { Card, CardHeader, CardFooter, CardTitle, CardAction, CardDescription, CardContent };
