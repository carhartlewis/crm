import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import overflowMenu from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import { Button, buttonVariants } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { PageShellHeading } from "@comp/ui/patterns/page-shell";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

const BackIcon = carbonIcon(arrowLeft);
const MenuIcon = carbonIcon(overflowMenu);

export function PageBreadcrumb({
  to,
  parent,
  title,
  children,
}: {
  to: "/policies" | "/workflows";
  parent: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <PageShellHeading>
      <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2">
        <Link
          to={to}
          search={{}}
          aria-label={`Back to ${parent}`}
          className={buttonVariants({
            variant: "ghost",
            size: "icon-sm",
            className: "group/back app-region-no-drag",
          })}
        >
          <BackIcon className="transition-transform group-hover/back:-translate-x-0.5" />
        </Link>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
          <Link
            to={to}
            search={{}}
            className="app-region-no-drag shrink-0 text-sm text-muted-foreground hover:text-foreground"
          >
            {parent}
          </Link>
          <span aria-hidden className="shrink-0 text-sm text-muted-foreground">
            /
          </span>
          <h1 className="min-w-0 truncate text-sm font-medium select-text">{title}</h1>
        </nav>
        {children}
      </div>
    </PageShellHeading>
  );
}

export function PageOptions({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} />}>
        <MenuIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
