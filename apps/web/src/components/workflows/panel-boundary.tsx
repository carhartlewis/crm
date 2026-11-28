import { Button } from "@crm/ui/components/button";
import { cn } from "@crm/ui/lib/utils";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { createContext, type ReactNode, use } from "react";

export interface PanelBoundaryProps {
  /** What failed, in words: "the step's code". */
  readonly what: string;
  /** A new key clears the error, such as another step. */
  readonly resetKey: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** What failed and the error view's layout, for `PanelError`. */
const PanelWhat = createContext("this panel");
const PanelClass = createContext<string | undefined>(undefined);

/**
 * A secondary panel's own error boundary (the canvas, the step detail, the Code tab). A failed
 * read or chunk shows here with Try again, and the rest of the editor stays.
 */
export function PanelBoundary({ what, resetKey, className, children }: PanelBoundaryProps) {
  return (
    <PanelWhat value={what}>
      <PanelClass value={className}>
        <CatchBoundary getResetKey={() => resetKey} errorComponent={PanelError}>
          {children}
        </CatchBoundary>
      </PanelClass>
    </PanelWhat>
  );
}

function PanelError({ error, reset }: ErrorComponentProps) {
  const what = use(PanelWhat);
  const className = use(PanelClass);
  const queries = useQueryErrorResetBoundary();

  return (
    <div className={cn("flex flex-col items-start gap-3 p-4 text-sm select-none", className)}>
      <p role="alert" className="text-pretty text-muted-foreground">
        {`CRM couldn't load ${what}.`}
        {error instanceof Error && error.message ? ` ${error.message}` : ""}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          // A failed suspense query throws again until its error is reset.
          queries.reset();
          reset();
        }}
      >
        Try again
      </Button>
    </div>
  );
}
